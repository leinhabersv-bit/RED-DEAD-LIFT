"""Shared projected knee geometry for replay and offline analysis."""

from math import acos, degrees, hypot
from typing import Protocol

MIN_VISIBILITY = 0.65


class ImageJoint(Protocol):
    @property
    def x(self) -> float: ...

    @property
    def y(self) -> float: ...

    @property
    def visibility(self) -> float: ...


def visible(joint: ImageJoint | None) -> bool:
    return joint is not None and joint.visibility >= MIN_VISIBILITY and 0 < joint.x < 1 and 0 < joint.y < 1


def knee_angle(hip: ImageJoint | None, knee: ImageJoint | None, ankle: ImageJoint | None, aspect: float) -> int | None:
    """Return the rounded unsigned included angle in the image plane."""
    if hip is None or knee is None or ankle is None or not all(map(visible, (hip, knee, ankle))):
        return None
    first = ((hip.x - knee.x) * aspect, hip.y - knee.y)
    second = ((ankle.x - knee.x) * aspect, ankle.y - knee.y)
    angle = included_angle_degrees(first, second)
    return round(angle) if angle is not None else None


def included_angle_degrees(first: tuple[float, float], second: tuple[float, float]) -> float | None:
    """Return the unsigned angle between two vectors in a common image plane."""
    length = hypot(*first) * hypot(*second)
    if length < 1e-8:
        return None
    cosine = (first[0] * second[0] + first[1] * second[1]) / length
    return degrees(acos(max(-1, min(1, cosine))))
