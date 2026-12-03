"""Dataset upload flow endpoints."""
from __future__ import annotations

import io
import json

import pandas as pd
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy.orm import Session

from app.core.deps import get_current_user
from app.db.session import get_db
from app.models.dataset import Dataset, DatasetSourceType, DatasetStatus
from app.models.user import User
from app.schemas.dataset import (
    DatasetPreviewRow,
    DatasetPublic,
    DatasetUploadResponse,
)
from app.services.activity import log_activity
from app.services.preprocessing import PreprocessingError, normalize_dataframe
from app.utils.masking import mask_consumer_number

router = APIRouter()

ALLOWED_EXTENSIONS = (".csv", ".xlsx", ".xls")
PREVIEW_LIMIT = 50

# Optional consumer-identity columns recognised in uploaded files.
CONSUMER_COLUMNS = {
    "consumer_number": ["consumer_number", "consumer_no", "consumer_id", "service_number",
                        "service_connection_number", "account_number"],
    "consumer_name": ["consumer_name", "customer_name", "name"],
    "meter_number": ["meter_number", "meter_no", "meter_id", "service_connection"],
    "category": ["category", "consumer_category", "tariff_category", "connection_category"],
    "connection_type": ["connection_type", "meter_type", "phase"],
    "location": ["location", "service_area", "area", "city", "region"],
}


def _single_value(series: pd.Series) -> str | None:
    values = series.dropna().astype(str).str.strip()
    values = values[values != ""].unique()
    return str(values[0]) if len(values) == 1 else None


def _extract_consumer_info(raw: pd.DataFrame, clean_df: pd.DataFrame) -> dict | None:
    """Capture consumer details present in the uploaded file (nothing invented).

    Identifiers are stored masked. Only the readings that survived cleaning
    are considered, so a multi-consumer file whose rows were reduced to one
    consumer (duplicate timestamps are removed) is reported accurately.
    """
    lower = {str(c).lower().strip(): c for c in raw.columns}
    cols = {
        key: next((lower[c] for c in cands if c in lower), None)
        for key, cands in CONSUMER_COLUMNS.items()
    }
    if not any(cols.values()):
        return None

    kept = raw.iloc[clean_df["source_row"].to_numpy()]
    info: dict = {"notes": []}

    num_col = cols["consumer_number"]
    if num_col is not None:
        in_file = raw[num_col].dropna().astype(str).str.strip()
        in_file = in_file[in_file != ""].nunique()
        analysed = kept[num_col].dropna().astype(str).str.strip()
        analysed_unique = analysed[analysed != ""].unique()
        info["consumers_in_file"] = int(in_file)
        info["consumers_analyzed"] = int(len(analysed_unique))
        if len(analysed_unique) == 1:
            info["consumer_number_masked"] = mask_consumer_number(str(analysed_unique[0]))
            if in_file > 1:
                info["notes"].append(
                    f"The uploaded file contained {in_file} consumer numbers. Readings with "
                    f"duplicate timestamps were removed during validation, so only this "
                    f"consumer's readings were analysed."
                )
        elif len(analysed_unique) > 1:
            info["is_multi_consumer"] = True
            info["notes"].append(
                f"Multi-consumer analysis: readings from {len(analysed_unique)} consumers in the "
                f"uploaded file were analysed together as a single series."
            )

    # Descriptive fields are only shown when they have one value for the analysed rows.
    if not info.get("is_multi_consumer"):
        for key in ("consumer_name", "category", "connection_type", "location"):
            if cols[key] is not None:
                value = _single_value(kept[cols[key]])
                if value:
                    info[key] = value
        if cols["meter_number"] is not None:
            meter = _single_value(kept[cols["meter_number"]])
            if meter:
                info["meter_number_masked"] = mask_consumer_number(meter)
    return info


def _read_upload(file: UploadFile, content: bytes) -> pd.DataFrame:
    name = (file.filename or "").lower()
    if name.endswith(".csv"):
        try:
            return pd.read_csv(io.BytesIO(content))
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Could not parse CSV file: {exc}",
            )
    if name.endswith((".xlsx", ".xls")):
        try:
            return pd.read_excel(io.BytesIO(content))
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Could not parse Excel file: {exc}",
            )
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Unsupported file type. Upload a CSV or Excel (.xlsx) file.",
    )


@router.post("/upload", response_model=DatasetUploadResponse)
async def upload_dataset(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> DatasetUploadResponse:
    name = (file.filename or "").lower()
    if not name.endswith(ALLOWED_EXTENSIONS):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported file type. Upload a CSV or Excel (.xlsx) file.",
        )

    content = await file.read()
    if not content:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="The file is empty.")

    raw = _read_upload(file, content)

    try:
        clean_df, detected, warnings = normalize_dataframe(raw, track_source_rows=True)
    except PreprocessingError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))

    consumer_info = _extract_consumer_info(raw, clean_df)
    clean_df = clean_df.drop(columns=["source_row"])

    dataset = Dataset(
        user_id=current_user.id,
        name=file.filename or "uploaded_dataset",
        source_type=DatasetSourceType.UPLOAD,
        file_path=None,
        dataset_metadata=json.dumps(
            {
                "detected_columns": detected,
                "warnings": warnings,
                "consumer_info": consumer_info,
                # Persist cleaned rows so analysis can reconstruct the dataframe.
                "rows": [
                    {
                        "timestamp": row["timestamp"].isoformat(),
                        "consumption_kwh": float(row["consumption_kwh"]),
                    }
                    for _, row in clean_df.iterrows()
                ],
            }
        ),
        record_count=len(clean_df),
        status=DatasetStatus.VALIDATED,
    )
    db.add(dataset)
    db.commit()
    db.refresh(dataset)

    log_activity(
        db,
        action="dataset_uploaded",
        user_id=current_user.id,
        entity_type="dataset",
        entity_id=dataset.id,
        metadata={"record_count": dataset.record_count},
    )

    preview_df = clean_df.head(PREVIEW_LIMIT)
    preview = [
        DatasetPreviewRow(
            timestamp=row["timestamp"].isoformat(),
            date=str(row["date"]),
            time=str(row["time"]),
            consumption_kwh=float(row["consumption_kwh"]),
        )
        for _, row in preview_df.iterrows()
    ]

    return DatasetUploadResponse(
        dataset=DatasetPublic.model_validate(dataset),
        detected_columns=detected,
        record_count=len(clean_df),
        preview=preview,
        warnings=warnings,
    )
