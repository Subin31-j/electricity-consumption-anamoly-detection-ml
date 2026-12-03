"""Report content assembly from persisted analysis results."""
from __future__ import annotations

import json
from typing import Dict

from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.analysis import Analysis
from app.models.anomaly import Anomaly
from app.models.consumer import ElectricityConsumer
from app.models.dataset import Dataset
from app.services.consumer_report import build_consumer_report, consumer_section
from app.utils.masking import mask_consumer_number

# Legacy technical disclaimer (kept for the existing `disclaimer` key).
DISCLAIMER = (
    "Anomalies indicate unusual consumption patterns identified by machine learning "
    "models. They do not prove electricity theft, equipment failure, or energy wastage."
)


def _consumer_info(db: Session, analysis: Analysis) -> Dict:
    """Identify the electricity consumer whose readings were analysed.

    Only uses stored records: the selected consumer profile, or consumer
    details captured from the uploaded file. The authenticated account holder
    is never substituted for the electricity consumer, and nothing is invented.
    """
    if analysis.consumer_id:
        c = db.get(ElectricityConsumer, analysis.consumer_id)
        if c is None:
            return consumer_section(
                source="consumer_record",
                source_label="Consumer Record",
                notes=["The consumer record used for this analysis is no longer available."],
            )
        return consumer_section(
            source="demo_profile" if c.is_demo else "consumer_record",
            source_label="Demo Consumer Profile" if c.is_demo else "Consumer Record",
            consumer_name=c.consumer_name,
            consumer_number_masked=mask_consumer_number(c.consumer_number),
            connection_type=c.meter_type,
            category=c.connection_type,
            location=c.location,
        )

    if analysis.dataset_id:
        ds = db.get(Dataset, analysis.dataset_id)
        if ds is None:
            return consumer_section(
                source="upload",
                source_label="Uploaded Dataset",
                notes=["The uploaded dataset used for this analysis is no longer available."],
            )
        meta = json.loads(ds.dataset_metadata) if ds.dataset_metadata else {}
        info = meta.get("consumer_info") or {}
        notes = list(info.get("notes") or [])
        if not info:
            notes.append("The uploaded file did not include consumer details, so they are not shown.")
        return consumer_section(
            source="upload",
            source_label="Uploaded Dataset",
            consumer_name=info.get("consumer_name"),
            consumer_number_masked=info.get("consumer_number_masked"),
            meter_number_masked=info.get("meter_number_masked"),
            connection_type=info.get("connection_type"),
            category=info.get("category"),
            location=info.get("location"),
            dataset_name=ds.name,
            is_multi_consumer=bool(info.get("is_multi_consumer")),
            notes=notes,
        )

    return consumer_section(source="unknown", source_label="Not Provided")


def build_report_content(db: Session, analysis: Analysis) -> Dict:
    """Assemble a report payload from a completed analysis.

    The original technical keys are preserved for API compatibility; the
    consumer-facing report is under `consumer_report`.
    """
    results = json.loads(analysis.results_json) if analysis.results_json else {}
    summary = results.get("summary", {})
    models = results.get("models", [])
    agreement = results.get("agreement", {})
    insights = results.get("insights", [])
    charts = results.get("charts", {})

    source = "Consumer" if analysis.consumer_id else "Uploaded dataset"

    anomaly_rows = [
        {
            "timestamp": a.timestamp,
            "consumption_kwh": a.consumption_kwh,
            "agreement_count": a.agreement_count,
            "iforest_label": a.iforest_label,
            "kmeans_label": a.kmeans_label,
            "lof_label": a.lof_label,
        }
        for a in db.query(Anomaly)
        .filter(Anomaly.analysis_id == analysis.id)
        .order_by(Anomaly.timestamp.asc())
        .all()
    ]

    consumer_report = None
    if results:
        consumer_report = build_consumer_report(
            models_used=analysis.models_used,
            record_count=analysis.record_count,
            summary=summary,
            agreement=agreement,
            model_configs=models,
            trend_points=charts.get("consumption_trend", []),
            anomaly_rows=anomaly_rows,
            consumer=_consumer_info(db, analysis),
            some_rate=settings.REPORT_ASSESSMENT_SOME_RATE,
            frequent_rate=settings.REPORT_ASSESSMENT_FREQUENT_RATE,
        )

    return {
        "identification": {
            "analysis_id": analysis.id,
            "source_type": source,
            "consumer_id": analysis.consumer_id,
            "dataset_id": analysis.dataset_id,
        },
        "analysis_date": analysis.created_at.isoformat() if analysis.created_at else None,
        "record_count": analysis.record_count,
        "models_used": analysis.models_used,
        "model_configuration": models,
        "summary": summary,
        "anomaly_counts": {
            "total_anomalies": summary.get("anomaly_count", analysis.anomaly_count),
            "anomaly_rate": summary.get("anomaly_rate"),
        },
        "model_agreement": agreement,
        "charts": charts,
        "insights": insights,
        "disclaimer": DISCLAIMER,
        "consumer_report": consumer_report,
    }
