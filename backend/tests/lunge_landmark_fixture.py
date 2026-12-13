"""Hand-authored projected geometry, interpolated at 50 Hz for lunge tests."""

from app.movement.evidence import Side
from app.movement.pose_processing import ImageFrame, Landmark

JOINTS = ("shoulder", "hip", "knee", "ankle")
LEAD_STAND = ((0.36, 0.23), (0.36, 0.45), (0.36, 0.65), (0.36, 0.85))
LEAD_PLANT = ((0.50, 0.23), (0.50, 0.45), (0.54, 0.65), (0.57, 0.85))
# At bottom the shank is vertical and the thigh is horizontal, so the included angle is exactly 90 degrees.
LEAD_BOTTOM = ((0.44, 0.44), (0.38, 0.66), (0.57, 0.66), (0.57, 0.85))
REAR_STAND = LEAD_STAND
REAR_BOTTOM = ((0.42, 0.44), (0.36, 0.66), (0.34, 0.78), (0.36, 0.85))

KEYFRAMES = (
    (0, LEAD_STAND, REAR_STAND),
    (200, LEAD_STAND, REAR_STAND),
    (400, LEAD_PLANT, REAR_STAND),
    (520, LEAD_PLANT, REAR_STAND),
    (820, LEAD_BOTTOM, REAR_BOTTOM),
    (980, LEAD_BOTTOM, REAR_BOTTOM),
    (1220, LEAD_PLANT, REAR_STAND),
    (1480, LEAD_STAND, REAR_STAND),
    (1740, LEAD_STAND, REAR_STAND),
)


def lunge_frames(lead: Side, *, mirrored: bool = False, offset: int = 0) -> list[ImageFrame]:
    def interpolate(a, b, fraction):
        joints = {name: (x + fraction * (xx - x), y + fraction * (yy - y))
                  for name, (x, y), (xx, yy) in zip(JOINTS, a, b, strict=True)}
        ankle_x, ankle_y = joints["ankle"]
        joints["heel"] = (ankle_x - 0.018, ankle_y + 0.02)
        joints["foot_index"] = (ankle_x + 0.045, ankle_y + 0.02)
        return {name: Landmark(1 - x if mirrored else x, y, 1.0) for name, (x, y) in joints.items()}

    frames = []
    for (start, lead_start, rear_start), (end, lead_end, rear_end) in zip(KEYFRAMES, KEYFRAMES[1:]):
        for time in range(start, end, 20):
            fraction = (time - start) / (end - start)
            front = interpolate(lead_start, lead_end, fraction)
            back = interpolate(rear_start, rear_end, fraction)
            left, right = (front, back) if lead == "left" else (back, front)
            frames.append(ImageFrame(time + offset, 600, 600, left, right))
    return frames
