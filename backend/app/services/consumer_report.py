"""Consumer-friendly report content.

Turns the persisted ML results of one analysis into plain-English sections an
ordinary electricity consumer can read. Every number here is derived from the
stored analysis (results_json + anomaly rows); nothing is invented. Pure
functions take plain data so they can be exercised without a database.
"""
from __future__ import annotations

from datetime import datetime
from typing import Dict, Iterable, List, Optional

import numpy as np
import pandas as pd

# ---------------------------------------------------------------------------
# Consumer-facing method labels. These describe how broadly each method looks
# at the data -- they are NOT severity, risk, confidence or accuracy levels.
# ---------------------------------------------------------------------------
METHOD_INFO = {
    "isolation_forest": {
        "label": "High-Level Analysis",
        "technical_name": "Isolation Forest",
        "explanation": "Identifies readings that differ noticeably from the overall usage pattern.",
    },
    "kmeans": {
        "label": "Medium-Level Analysis",
        "technical_name": "K-Means",
        "explanation": "Groups similar usage patterns and helps identify readings that differ from their group.",
    },
    "lof": {
        "label": "Low-Level Analysis",
        "technical_name": "Local Outlier Factor (LOF)",
        "explanation": "Examines whether a reading differs from nearby, similar usage patterns.",
    },
}
METHOD_ORDER = ["isolation_forest", "kmeans", "lof"]
LABEL_FIELD = {"isolation_forest": "iforest_label", "kmeans": "kmeans_label", "lof": "lof_label"}
CONFIG_NAME = {"isolation_forest": "Isolation Forest", "kmeans": "K-Means", "lof": "Local Outlier Factor"}

METHOD_LABEL_NOTE = (
    "High-, Medium- and Low-Level describe how broadly each method looks at the "
    "readings, from the overall pattern down to nearby similar readings. They are "
    "not levels of severity or risk, and no method is assumed to be more accurate "
    "than the others."
)

DISCLAIMER = (
    "This report identifies unusual electricity consumption patterns from the available "
    "data. Unusual readings do not necessarily indicate electricity theft, meter faults, "
    "equipment problems, or energy wastage. The findings should be reviewed alongside "
    "actual usage, meter readings, and other relevant information."
)

ASSESSMENT_TITLES = {
    "mostly_normal": "Mostly Normal",
    "some_unusual": "Some Unusual Patterns Detected",
    "frequent_unusual": "Frequent Unusual Patterns Detected",
}

TIME_OF_DAY = [
    ("night", "Night", "12 AM - 6 AM", range(0, 6)),
    ("morning", "Morning", "6 AM - 12 PM", range(6, 12)),
    ("afternoon", "Afternoon", "12 PM - 6 PM", range(12, 18)),
    ("evening", "Evening", "6 PM - 12 AM", range(18, 24)),
]

MIN_BASELINE_READINGS = 5      # fewer normal readings than this -> no comparison
MUCH_FACTOR = 2.0              # "much higher" = >= 2x usual; "much lower" = <= 0.5x usual
MAX_DAILY_POINTS = 400         # beyond this the chart switches to weekly totals
NOT_PROVIDED = "Not Provided"


# ---------------------------------------------------------------------------
# Small formatting helpers (output is plain English, so keep numbers readable)
# ---------------------------------------------------------------------------
def _n(value: float | int) -> str:
    return f"{int(value):,}"


def _kwh(value: Optional[float]) -> str:
    if value is None:
        return "-"
    v = float(value)
    if abs(v) >= 1000:
        return f"{v:,.0f}"
    if abs(v) >= 10:
        return f"{v:,.1f}"
    return f"{v:,.2f}"


def _pct(part: int, whole: int) -> float:
    return round(part / whole * 100, 1) if whole else 0.0


def _date_label(ts: pd.Timestamp | datetime) -> str:
    return pd.Timestamp(ts).strftime("%d %b %Y")


def _month_label(period: pd.Period) -> str:
    return period.to_timestamp().strftime("%B %Y")


def _join(items: List[str]) -> str:
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


def _plural(count: int, singular: str, plural: Optional[str] = None) -> str:
    return singular if count == 1 else (plural or singular + "s")


# ---------------------------------------------------------------------------
# Reading interval
# ---------------------------------------------------------------------------
_NAMED_INTERVALS = {900: "15-minute", 1800: "30-minute", 3600: "hourly", 86400: "daily", 604800: "weekly"}


def detect_interval(timestamps: pd.Series) -> Dict:
    """Infer the recording interval from timestamps.

    The interval is only named (e.g. "hourly") when at least 90% of the gaps
    between consecutive readings equal the typical gap. Otherwise readings are
    described simply as "recorded readings" -- we never assume an interval the
    data does not support.
    """
    ts = pd.to_datetime(pd.Series(timestamps)).dropna().sort_values()
    diffs = ts.diff().dropna().dt.total_seconds()
    diffs = diffs[diffs > 0]
    if diffs.empty:
        return {"seconds": None, "regular": False, "name": None,
                "reading_label": "recorded reading", "unit": "kWh per recorded reading"}

    median = float(diffs.median())
    regular = bool((np.isclose(diffs, median)).mean() >= 0.9)
    name = None
    if regular:
        sec = int(round(median))
        if sec in _NAMED_INTERVALS:
            name = _NAMED_INTERVALS[sec]
        elif sec < 3600 and sec % 60 == 0:
            name = f"{sec // 60}-minute"
        elif sec < 86400 and sec % 3600 == 0:
            name = f"{sec // 3600}-hour"
        elif 28 * 86400 <= sec <= 31 * 86400:
            name = "monthly"
    reading_label = f"{name} reading" if name else "recorded reading"
    return {
        "seconds": int(round(median)),
        "regular": regular,
        "name": name,
        "reading_label": reading_label,
        "unit": f"kWh per {reading_label}",
    }


# ---------------------------------------------------------------------------
# Usual-consumption baseline
# ---------------------------------------------------------------------------
def _baseline(trend: pd.DataFrame, by_hour: bool) -> Dict[int, Dict[str, float]]:
    """Usual range per hour of day (or overall) from readings NO method flagged.

    Range = middle half (25th-75th percentile) of those normal readings; the
    comparison value is their median. This is a statistical description of
    this consumer's own data, not an official consumption limit.
    """
    normal = trend[~trend["is_anomaly"]]
    if normal.empty:
        return {}
    keys = normal["timestamp"].dt.hour if by_hour else pd.Series(0, index=normal.index)
    out: Dict[int, Dict[str, float]] = {}
    for key, values in normal.groupby(keys)["consumption_kwh"]:
        if len(values) < MIN_BASELINE_READINGS:
            continue
        out[int(key)] = {
            "low": float(values.quantile(0.25)),
            "median": float(values.median()),
            "high": float(values.quantile(0.75)),
        }
    return out


def _classify(value: float, base: Optional[Dict[str, float]], by_hour: bool) -> Dict:
    """Plain-English comparison of one reading against its usual range."""
    context = " for this time of day" if by_hour else ""
    if not base:
        return {"direction": "unknown", "observation": "Differed from the usual consumption pattern"}
    median, low, high = base["median"], base["low"], base["high"]
    if value > high:
        much = median > 0 and value >= median * MUCH_FACTOR
        return {
            "direction": "much_higher" if much else "higher",
            "observation": f"{'Much higher' if much else 'Higher'} than usual{context}",
        }
    if value < low:
        much = value <= median / MUCH_FACTOR
        if value == 0:
            text = f"No consumption recorded, which is unusual{context}"
        else:
            text = f"{'Much lower' if much else 'Lower'} than usual{context}"
        return {"direction": "much_lower" if much else "lower", "observation": text}
    return {
        "direction": "within",
        "observation": f"Within the usual range{context}, but did not fit the surrounding usage pattern",
    }


# ---------------------------------------------------------------------------
# Main builder
# ---------------------------------------------------------------------------
def build_consumer_report(
    *,
    models_used: str,
    record_count: int,
    summary: Dict,
    agreement: Dict,
    model_configs: List[Dict],
    trend_points: List[Dict],
    anomaly_rows: Iterable[Dict],
    consumer: Dict,
    some_rate: float,
    frequent_rate: float,
) -> Dict:
    """Assemble every consumer-facing section from real analysis output.

    anomaly_rows: dicts with timestamp, consumption_kwh, agreement_count and
    iforest_label / kmeans_label / lof_label (records flagged by >= 1 method).
    """
    methods_run = [m for m in METHOD_ORDER if m in (models_used or "").split(",")]
    total = int(summary.get("total_records") or record_count or 0)
    unusual_total = int(summary.get("anomaly_count") or 0)

    # ---- full reading series ------------------------------------------------
    trend = pd.DataFrame(trend_points or [], columns=["timestamp", "consumption_kwh", "is_anomaly"])
    if not trend.empty:
        trend["timestamp"] = pd.to_datetime(trend["timestamp"])
        trend["consumption_kwh"] = trend["consumption_kwh"].astype(float)
        trend["is_anomaly"] = trend["is_anomaly"].astype(bool)
        trend = trend.sort_values("timestamp").reset_index(drop=True)

    interval = detect_interval(trend["timestamp"]) if not trend.empty else detect_interval(pd.Series([], dtype="datetime64[ns]"))
    by_hour = bool(interval["seconds"] and interval["seconds"] < 86400)

    period = None
    usage = None
    if not trend.empty:
        start, end = trend["timestamp"].iloc[0], trend["timestamp"].iloc[-1]
        days_covered = int(trend["timestamp"].dt.normalize().nunique())
        total_kwh = float(trend["consumption_kwh"].sum())
        peak_idx = int(trend["consumption_kwh"].idxmax())
        period = {
            "start": start.isoformat(),
            "end": end.isoformat(),
            "start_label": _date_label(start),
            "end_label": _date_label(end),
            "days_covered": days_covered,
        }
        usage = {
            "total_kwh": round(total_kwh, 2),
            "average_per_day_kwh": round(total_kwh / days_covered, 2) if days_covered and by_hour else None,
            "average_reading_kwh": summary.get("average_consumption"),
            "peak_reading_kwh": summary.get("peak_consumption"),
            "peak_reading_at": trend["timestamp"].iloc[peak_idx].isoformat(),
            "minimum_reading_kwh": summary.get("minimum_consumption"),
        }

    # ---- unusual readings with plain-English comparison ---------------------
    baseline = _baseline(trend, by_hour) if not trend.empty else {}
    readings: List[Dict] = []
    for row in anomaly_rows:
        ts = pd.Timestamp(row["timestamp"])
        value = float(row["consumption_kwh"])
        base = baseline.get(ts.hour if by_hour else 0)
        cls = _classify(value, base, by_hour)
        methods = [METHOD_INFO[m]["label"] for m in methods_run if row.get(LABEL_FIELD[m])]
        item = {
            "timestamp": ts.isoformat(),
            "consumption_kwh": round(value, 4),
            "methods_count": int(row.get("agreement_count") or len(methods)),
            "methods": methods,
            "direction": cls["direction"],
            "observation": cls["observation"],
            "usual_kwh": None, "usual_low_kwh": None, "usual_high_kwh": None,
            "difference_kwh": None, "difference_pct": None,
        }
        if base:
            diff = value - base["median"]
            item.update(
                usual_kwh=round(base["median"], 4),
                usual_low_kwh=round(base["low"], 4),
                usual_high_kwh=round(base["high"], 4),
                difference_kwh=round(diff, 4),
                difference_pct=round(diff / base["median"] * 100, 1) if base["median"] > 0 else None,
            )
        readings.append(item)
    readings.sort(key=lambda r: r["timestamp"])

    directions = {k: 0 for k in ("much_higher", "higher", "within", "lower", "much_lower", "unknown")}
    for r in readings:
        directions[r["direction"]] += 1
    higher = directions["much_higher"] + directions["higher"]
    lower = directions["much_lower"] + directions["lower"]

    # ---- when did it happen -------------------------------------------------
    when = _when_breakdown(trend, readings, by_hour)

    # ---- chart series --------------------------------------------------------
    usage_series = _usage_series(trend)

    # ---- agreement ------------------------------------------------------------
    comparison = _agreement_section(agreement, unusual_total, total, len(methods_run))

    # ---- assessment ------------------------------------------------------------
    assessment = _assessment(
        total=total, unusual_total=unusual_total, comparison=comparison,
        methods_count=len(methods_run), some_rate=some_rate, frequent_rate=frequent_rate,
        consumer=consumer, period=period, when=when, higher=higher, lower=lower,
    )

    # ---- methods ---------------------------------------------------------------
    counts_by_config = {c.get("name"): c.get("anomaly_count") for c in model_configs or []}
    methods = [
        {
            "key": m,
            "label": METHOD_INFO[m]["label"],
            "explanation": METHOD_INFO[m]["explanation"],
            "technical_name": METHOD_INFO[m]["technical_name"],
            "readings_identified": counts_by_config.get(CONFIG_NAME[m]),
        }
        for m in methods_run
    ]

    findings = _findings(
        total=total, unusual_total=unusual_total, interval=interval, period=period, usage=usage,
        comparison=comparison, when=when, higher=higher, lower=lower,
        within=directions["within"], has_baseline=bool(baseline),
    )
    recommendations = _recommendations(
        unusual_total=unusual_total, comparison=comparison, when=when, higher=higher,
        lower=lower, directions=directions, consumer=consumer, by_hour=by_hour,
    )

    return {
        "consumer": consumer,
        "period": period,
        "interval": interval,
        "usage": usage,
        "cards": {
            "readings_analyzed": total,
            "unusual_readings": unusual_total,
            "unusual_percentage": round(float(summary.get("anomaly_rate") or _pct(unusual_total, total)), 1),
            "average_reading_kwh": summary.get("average_consumption"),
            "unit": interval["unit"],
        },
        "assessment": assessment,
        "findings": findings,
        "methods": methods,
        "methods_note": METHOD_LABEL_NOTE,
        "comparison": comparison,
        "usage_series": usage_series,
        "when": when,
        "differences": {**directions, "higher_total": higher, "lower_total": lower},
        "unusual_readings": readings,
        "usual_range_note": (
            (
                "The usual range is the middle half (25th to 75th percentile) of this consumer's "
                "readings at the same hour of day that no analysis method identified as unusual. "
                "The usual value is the middle (median) of those readings."
                if by_hour else
                "The usual range is the middle half (25th to 75th percentile) of this consumer's "
                "readings that no analysis method identified as unusual. The usual value is the "
                "middle (median) of those readings."
            )
            + " It describes this data only and is not an official electricity limit."
        ) if baseline else None,
        "recommendations": recommendations,
        "disclaimer": DISCLAIMER,
        "data_source_note": _data_source_note(consumer),
    }


# ---------------------------------------------------------------------------
# Section helpers
# ---------------------------------------------------------------------------
def _when_breakdown(trend: pd.DataFrame, readings: List[Dict], by_hour: bool) -> Dict:
    if not readings or trend.empty:
        return {"months": [], "time_of_day": [], "top_days": []}

    unusual = pd.DataFrame({"timestamp": pd.to_datetime([r["timestamp"] for r in readings])})

    # Months
    all_months = trend["timestamp"].dt.to_period("M").value_counts()
    un_months = unusual["timestamp"].dt.to_period("M").value_counts()
    months = [
        {
            "month": str(p),
            "label": _month_label(p),
            "unusual": int(un_months.get(p, 0)),
            "readings": int(all_months[p]),
            "share_pct": _pct(int(un_months.get(p, 0)), int(all_months[p])),
        }
        for p in sorted(all_months.index)
    ]

    # Time of day (only meaningful for sub-daily readings)
    tod: List[Dict] = []
    if by_hour:
        all_hours = trend["timestamp"].dt.hour
        un_hours = unusual["timestamp"].dt.hour
        for key, label, span, hours in TIME_OF_DAY:
            n_all = int(all_hours.isin(hours).sum())
            n_un = int(un_hours.isin(hours).sum())
            tod.append({"key": key, "label": label, "span": span, "unusual": n_un,
                        "readings": n_all, "share_pct": _pct(n_un, n_all)})

    # Days with the most unusual readings
    day_counts = unusual["timestamp"].dt.normalize().value_counts()
    top = day_counts.sort_values(ascending=False, kind="stable").head(5)
    top_days = [
        {"date": d.date().isoformat(), "label": _date_label(d), "unusual": int(c)}
        for d, c in sorted(top.items(), key=lambda kv: (-kv[1], kv[0]))
    ]
    return {"months": months, "time_of_day": tod, "top_days": top_days}


def _usage_series(trend: pd.DataFrame) -> Optional[Dict]:
    """Daily (or weekly, for long periods) totals for the usage chart.

    Totals are sums of the recorded kWh readings; the underlying analysis is
    untouched. A period is highlighted when it contains >= 1 unusual reading.
    """
    if trend.empty:
        return None
    df = trend.assign(day=trend["timestamp"].dt.normalize())
    granularity = "day"
    if df["day"].nunique() > MAX_DAILY_POINTS:
        granularity = "week"
        df["day"] = df["timestamp"].dt.to_period("W-SUN").dt.start_time
    grouped = df.groupby("day").agg(
        total_kwh=("consumption_kwh", "sum"),
        readings=("consumption_kwh", "size"),
        unusual=("is_anomaly", "sum"),
    )
    return {
        "granularity": granularity,
        "unit": "kWh per day" if granularity == "day" else "kWh per week",
        "points": [
            {
                "date": d.date().isoformat(),
                "total_kwh": round(float(r.total_kwh), 3),
                "readings": int(r.readings),
                "unusual": int(r.unusual),
            }
            for d, r in grouped.iterrows()
        ],
    }


def _agreement_section(agreement: Dict, unusual_total: int, total: int, methods_count: int) -> Optional[Dict]:
    if methods_count < 2 or not agreement:
        return None
    three = int(agreement.get("detected_by_all_three") or 0)
    two = int(agreement.get("detected_by_two") or 0)
    one = int(agreement.get("detected_by_one") or 0)
    flagged = three + two + one
    groups = []
    if methods_count >= 3:
        groups.append({"key": "three", "methods": 3, "count": three,
                       "text": "All three methods identified these readings as unusual."})
    groups.append({"key": "two", "methods": 2, "count": two,
                   "text": "Two methods identified these readings as unusual."})
    groups.append({"key": "one", "methods": 1, "count": one,
                   "text": "One method identified these readings as unusual."})
    for g in groups:
        g["share_of_unusual_pct"] = _pct(g["count"], flagged)
    multi = three + two

    if flagged == 0:
        explanation = "None of the analysis methods identified any reading as unusual."
    else:
        parts = []
        if methods_count >= 3 and three:
            parts.append(f"{_n(three)} {_plural(three, 'reading was', 'readings were')} identified as unusual by all three analysis methods.")
        if multi:
            parts.append(
                "Agreement between methods provides additional evidence of an unusual pattern, "
                "but it does not prove that a physical fault or other problem exists."
            )
        else:
            parts.append(
                "No reading was identified by more than one method, so none of the unusual "
                "readings were confirmed by a second method."
            )
        explanation = " ".join(parts)

    return {
        "groups": groups,
        "flagged_total": flagged,
        "multi_method": multi,
        "multi_method_pct_of_all": _pct(multi, total),
        "consistent": flagged == unusual_total,
        "explanation": explanation,
    }


def _assessment(*, total, unusual_total, comparison, methods_count, some_rate, frequent_rate,
                consumer, period, when, higher, lower) -> Dict:
    identified = (consumer.get("consumer_name") or consumer.get("consumer_number")) and not consumer.get("is_multi_consumer")
    who = "This consumer's" if identified else "The"
    span = f" between {period['start_label']} and {period['end_label']}" if period else ""
    multi = comparison["multi_method"] if comparison else 0
    multi_rate = comparison["multi_method_pct_of_all"] if comparison else 0.0

    if unusual_total == 0:
        level = "mostly_normal"
        basis = "No reading was identified as unusual by any analysis method."
    elif methods_count >= 2:
        if multi_rate >= frequent_rate:
            level = "frequent_unusual"
        elif multi_rate >= some_rate:
            level = "some_unusual"
        else:
            level = "mostly_normal"
        basis = (
            f"Based on the share of readings identified as unusual by at least two analysis methods "
            f"({multi_rate}% here). Below {some_rate:g}% is rated Mostly Normal, {some_rate:g}% to "
            f"{frequent_rate:g}% Some Unusual Patterns, and {frequent_rate:g}% or more Frequent "
            f"Unusual Patterns."
        )
    else:
        level = "some_unusual"
        basis = (
            "Only one analysis method was used, so the unusual readings could not be cross-checked "
            "by a second method. Single-method results are not rated above Some Unusual Patterns."
        )

    sentences = [f"{who} electricity consumption was analysed using {_n(total)} historical readings{span}."]
    if unusual_total == 0:
        sentences.append("All readings followed the observed usage pattern; none were identified as unusual.")
    else:
        rate = _pct(unusual_total, total)
        if level == "mostly_normal":
            sentences.append(
                f"Most readings followed the usual pattern. {_n(unusual_total)} "
                f"{_plural(unusual_total, 'reading')} ({rate}%) differed from it"
                + (f", but only {_n(multi)} of these {_plural(multi, 'was', 'were')} identified by more than one method." if methods_count >= 2 else ".")
            )
        elif level == "some_unusual":
            sentences.append(
                f"Most readings followed the usual pattern, while {_n(unusual_total)} "
                f"{_plural(unusual_total, 'reading')} ({rate}%) differed from it"
                + (f"; {_n(multi)} of these {_plural(multi, 'was', 'were')} identified by more than one method." if methods_count >= 2 else ".")
            )
        else:
            sentences.append(
                f"A comparatively high number of readings differed from the usual pattern: "
                f"{_n(unusual_total)} ({rate}%), of which {_n(multi)} {_plural(multi, 'was', 'were')} "
                f"identified by more than one method."
            )
        if higher or lower:
            if higher >= lower * 2:
                sentences.append("Most of these readings were higher than usual for their time.")
            elif lower >= higher * 2:
                sentences.append("Most of these readings were lower than usual for their time.")
            else:
                sentences.append("These included both higher-than-usual and lower-than-usual readings.")
        peak = _peak_period(when)
        if peak:
            sentences.append(peak)
        sentences.append("Review the dates and values highlighted in this report to understand when these differences occurred.")

    return {
        "level": level,
        "title": ASSESSMENT_TITLES[level],
        "summary": " ".join(sentences),
        "basis": basis,
        "thresholds": {"some_rate": some_rate, "frequent_rate": frequent_rate},
        "note": (
            "Each analysis method highlights the readings that stand out most within this data, "
            "so a small share of readings is usually highlighted even when overall usage is regular."
        ),
    }


def _peak_period(when: Dict) -> Optional[str]:
    """One sentence on where unusual readings concentrated, if they clearly did."""
    tod = [t for t in when.get("time_of_day", []) if t["readings"]]
    total_un = sum(t["unusual"] for t in tod)
    if tod and total_un:
        top = max(tod, key=lambda t: t["share_pct"])
        overall = _pct(total_un, sum(t["readings"] for t in tod))
        if top["share_pct"] >= overall * 1.5:
            return (f"Unusual readings were most common during the {top['label'].lower()} "
                    f"({top['span']}), where {top['share_pct']}% of readings were unusual.")
    months = [m for m in when.get("months", []) if m["unusual"]]
    if len(months) >= 2:
        top = sorted(months, key=lambda m: -m["unusual"])[:2]
        return f"The months with the most unusual readings were {_join([m['label'] for m in top])}."
    return None


def _findings(*, total, unusual_total, interval, period, usage, comparison, when,
              higher, lower, within, has_baseline) -> List[str]:
    out: List[str] = []
    span = f", recorded between {period['start_label']} and {period['end_label']}" if period else ""
    kind = f" {interval['name']}" if interval.get("name") else ""
    out.append(f"The system analysed {_n(total)}{kind} electricity readings{span}.")

    if usage:
        line = f"In total, {_kwh(usage['total_kwh'])} kWh was recorded over {_n(period['days_covered'])} {_plural(period['days_covered'], 'day')}"
        if usage.get("average_per_day_kwh") is not None:
            line += f", about {_kwh(usage['average_per_day_kwh'])} kWh per day on average"
        out.append(line + ".")
        if usage.get("peak_reading_kwh") is not None:
            out.append(
                f"The highest single reading was {_kwh(usage['peak_reading_kwh'])} {interval['unit']}, "
                f"on {_date_label(usage['peak_reading_at'])} at {pd.Timestamp(usage['peak_reading_at']).strftime('%H:%M')}."
            )

    if unusual_total == 0:
        out.append("No readings showed patterns that differed from the usual consumption.")
        return out

    out.append(
        f"{_n(unusual_total)} {_plural(unusual_total, 'reading')} ({_pct(unusual_total, total)}%) "
        f"showed patterns that differed from the usual consumption."
    )
    if has_baseline and (higher or lower or within):
        bits = []
        if higher:
            bits.append(f"{_n(higher)} {_plural(higher, 'was', 'were')} higher than the usual range")
        if lower:
            bits.append(f"{_n(lower)} {_plural(lower, 'was', 'were')} lower than the usual range")
        if within:
            bits.append(f"{_n(within)} {_plural(within, 'was', 'were')} within the usual range but out of step with the readings around {_plural(within, 'it', 'them')}")
        out.append(f"Of the unusual readings, {_join(bits)}.")
    if comparison:
        if comparison["multi_method"]:
            out.append(
                f"{_n(comparison['multi_method'])} unusual {_plural(comparison['multi_method'], 'reading was', 'readings were')} "
                f"identified by more than one analysis method."
            )
        else:
            out.append("Each unusual reading was identified by only one analysis method.")
    peak = _peak_period(when)
    if peak:
        out.append(peak)
    if when.get("top_days"):
        days = [d["label"] for d in when["top_days"][:3]]
        out.append(f"The dates with the most unusual readings were {_join(days)}.")
    out.append("Review the highlighted dates to see when electricity usage changed noticeably.")
    return out


def _recommendations(*, unusual_total, comparison, when, higher, lower, directions, consumer, by_hour) -> List[str]:
    if unusual_total == 0:
        recs = [
            "No unusual readings were found, so no follow-up is suggested by this analysis.",
            "Keep an eye on your electricity bills and meter readings as usual, and run a new analysis if your usage changes.",
        ]
        return recs

    recs: List[str] = []
    top_days = [d["label"] for d in when.get("top_days", [])[:3]]
    if top_days:
        recs.append(f"Review your electricity usage around the highlighted dates, starting with {_join(top_days)}.")
    else:
        recs.append("Review your electricity usage around the highlighted dates.")
    if comparison and comparison["groups"] and comparison["groups"][0]["methods"] == 3 and comparison["groups"][0]["count"]:
        recs.append("Look first at the readings identified by all three analysis methods, as these stood out most consistently.")
    if higher:
        recs.append("Check whether any major appliances (such as heaters, air conditioners, pumps or motors) were used more often or for longer during these periods.")
    night = next((t for t in when.get("time_of_day", []) if t["key"] == "night"), None)
    if by_hour and night and night["unusual"] and night["share_pct"] >= 1.5 * _pct(
        sum(t["unusual"] for t in when["time_of_day"]), sum(t["readings"] for t in when["time_of_day"]) or 1
    ):
        recs.append("Several unusual readings occurred at night. Check whether any equipment was left running overnight.")
    if lower:
        recs.append("For lower-than-usual readings, consider whether the premises were unoccupied or the power supply was interrupted at those times.")
    recs.append("Compare the unusual readings with your household or business activity on those days, such as guests, events or changes in working hours.")
    recs.append("If unexpected patterns continue, consider checking your meter readings and contacting your electricity service provider.")
    if directions.get("much_higher") or directions.get("much_lower"):
        recs.append("If the readings appear inconsistent with your actual usage, ask your service provider to verify the meter or the recorded consumption.")
    if consumer.get("source") == "demo_profile":
        recs.append("This report uses a demo consumer profile, so these steps are shown for demonstration only.")
    return recs


def _data_source_note(consumer: Dict) -> str:
    source = consumer.get("source")
    if source == "demo_profile":
        base = "This report uses historical readings from a configured demo consumer profile."
    elif source == "upload":
        name = consumer.get("dataset_name")
        base = (f"This report uses historical data uploaded to ECAD (file: {name})." if name
                else "This report uses historical data uploaded to ECAD.")
    elif source == "consumer_record":
        base = "This report uses historical readings stored in ECAD for this consumer."
    else:
        base = "This report uses historical readings stored in ECAD."
    return base + " ECAD is not connected to a live electricity meter or an electricity board database."


def consumer_section(
    *,
    source: str,
    source_label: str,
    consumer_name: Optional[str] = None,
    consumer_number_masked: Optional[str] = None,
    meter_number_masked: Optional[str] = None,
    connection_type: Optional[str] = None,
    category: Optional[str] = None,
    location: Optional[str] = None,
    dataset_name: Optional[str] = None,
    is_multi_consumer: bool = False,
    notes: Optional[List[str]] = None,
) -> Dict:
    """Normalised consumer block; missing values become None (UI shows 'Not Provided')."""
    return {
        "source": source,
        "source_label": source_label,
        "consumer_name": consumer_name or None,
        "consumer_number": consumer_number_masked or None,
        "meter_number": meter_number_masked or None,
        "connection_type": connection_type or None,
        "category": category or None,
        "location": location or None,
        "dataset_name": dataset_name or None,
        "is_multi_consumer": is_multi_consumer,
        "notes": notes or [],
        "not_provided_label": NOT_PROVIDED,
    }
