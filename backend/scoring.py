"""Risk-profile scoring used by POST /api/score."""

from math import isfinite

# Metric order: revenue growth, operating margin, debt/assets, P/E, volatility.
WEIGHTS = {
    "Balanced": (20, 20, 20, 20, 20),
    "Conservative": (10, 20, 30, 15, 25),
    "Growth": (35, 20, 10, 20, 15),
}


def metric_points(index, value):
    """Translate a validated metric into its rubric points."""
    if value is None or (index == 3 and value <= 0):
        return None
    if index == 0:
        return 0 if value < 0 else 50 if value < 10 else 100
    if index == 1:
        return 0 if value < 5 else 50 if value < 15 else 100
    if index == 2:
        return 0 if value > 60 else 50 if value >= 30 else 100
    if index == 3:
        return 0 if value > 35 else 50 if value > 20 else 100
    return 0 if value > 40 else 50 if value >= 20 else 100


def score_company(metrics, profile, owned, issue):
    """Weight available rubric points and assign the appropriate screening label."""
    points = [metric_points(index, value) for index, value in enumerate(metrics)]
    if issue or None in points:
        return {"points": points, "score": None, "label": "Insufficient information"}

    score = sum(point * weight for point, weight in zip(points, WEIGHTS[profile])) / 100
    if score >= 75:
        label = "Buy candidate"
    elif score >= 45:
        label = "Hold" if owned else "Watch"
    else:
        label = "Consider Selling" if owned else "Avoid under these criteria"
    return {"points": points, "score": score, "label": label}


def score_request(payload):
    """Validate and score a batch of one to three dashboard rows."""
    if not isinstance(payload, dict):
        raise ValueError("Send a JSON object.")
    profile = payload.get("profile")
    if not isinstance(profile, str) or profile not in WEIGHTS:
        raise ValueError("Choose Balanced, Conservative, or Growth.")

    companies = payload.get("companies")
    if not isinstance(companies, list) or not 1 <= len(companies) <= 3:
        raise ValueError("Send one to three companies.")

    scores = []
    for company in companies:
        if not isinstance(company, dict):
            raise ValueError("Each company must be a JSON object.")
        metrics = company.get("metrics")
        if (
            not isinstance(metrics, list)
            or len(metrics) != 5
            or any(
                value is not None
                and (
                    type(value) not in (int, float)
                    or abs(value) > 1e12
                    or not isfinite(value)
                )
                for value in metrics
            )
        ):
            raise ValueError("Send five finite metric values or nulls.")
        owned = company.get("owned")
        issue = company.get("issue")
        if type(owned) is not bool or (
            issue is not None and not isinstance(issue, str)
        ):
            raise ValueError("Send an ownership flag and an optional issue message.")
        scores.append(score_company(metrics, profile, owned, issue))
    return {"scores": scores}
