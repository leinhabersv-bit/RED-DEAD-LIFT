"""Authored treadmill cycles. Event oracles are specified before sampling the poses."""

from dataclasses import dataclass
from math import cos, pi

from app.movement.pose_processing import ImageFrame, Landmark


@dataclass(frozen=True, slots=True)
class GaitTiming:
    first_contact_ms: int
    cycle_ms: int = 600
    stance_ms: int = 220

    def events(self, start_ms: int, end_ms: int) -> list[tuple[int, int, int]]:
        frames = []
        for contact in range(self.first_contact_ms, end_ms, self.cycle_ms):
            subsequent = contact + self.cycle_ms
            if start_ms <= contact and subsequent <= end_ms:
                frames.append((contact, contact + self.stance_ms, subsequent))
        return frames


LEFT = GaitTiming(200)
RIGHT = GaitTiming(500)


def running_frames(
    left: GaitTiming = LEFT, right: GaitTiming = RIGHT, *, end_ms: int = 3340,
    frame_times: list[int] | None = None, mirrored: bool = False,
) -> list[ImageFrame]:
    def pose(time, timing):
        phase = (time - timing.first_contact_ms) % timing.cycle_ms
        lift = timing.stance_ms
        period = timing.cycle_ms
        # Each initial contact is on the deck. Toe-off is the first sample
        # at full vertical clearance. Values between those anchors are authored.
        knots = (
            (0, 0.12, 0.0),
            (lift - 40, -0.10, 0.0),
            (lift - 20, -0.12, 0.012),
            (lift, -0.13, 0.06),
            ((lift + period) // 2, 0.015, 0.18),
            (period - 20, 0.12, 0.045),
            (period, 0.12, 0.0),
        )
        for (start, from_x, from_y), (end, to_x, to_y) in zip(knots, knots[1:]):
            if start <= phase < end:
                fraction = (phase - start) / (end - start)
                foot_x = 0.50 + from_x + fraction * (to_x - from_x)
                foot_y = 0.84 - (from_y + fraction * (to_y - from_y))
                break
        hip_y = 0.40 + 0.015 * cos(2 * pi * phase / period)
        landmarks = {
            "heel": (foot_x - 0.032, foot_y - 0.004),
            "foot_index": (foot_x + 0.032, foot_y),
            "ankle": (foot_x, foot_y - 0.035),
            "hip": (0.50, hip_y),
            "knee": ((0.50 + foot_x) / 2 + 0.035, (hip_y + foot_y - 0.035) / 2),
            "shoulder": (0.53, hip_y - 0.205),
        }
        return {joint: Landmark(1 - x if mirrored else x, y, 1) for joint, (x, y) in landmarks.items()}

    times = frame_times if frame_times is not None else range(0, end_ms + 1, 20)
    return [ImageFrame(time, 600, 600, pose(time, left), pose(time, right)) for time in times]
