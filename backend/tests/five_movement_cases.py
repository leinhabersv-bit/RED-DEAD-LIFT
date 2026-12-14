"""Synthetic registry inputs with geometry and event expectations from authored fixtures."""

from dataclasses import dataclass
from math import atan2, degrees

from app.movement.pose_processing import ImageFrame, Landmark
from deadlift_landmark_fixture import hinge_frames
from jump_landmark_fixture import LANDING_MS, TAKEOFF_MS, jump_frames
from lunge_landmark_fixture import lunge_frames
from running_landmark_fixture import LEFT, RIGHT, running_frames
from test_offline_pose_processing import capture
from test_squat_kernel import frames_for


@dataclass(frozen=True)
class Case:
    movement: str
    protocol: str
    frames: tuple[ImageFrame, ...]
    count: int
    metric: str
    angle: float
    event: str
    time: int

    @property
    def binding(self):
        return capture(movement=self.movement, protocol=self.protocol)


def squat_frames():
    return tuple(
        ImageFrame(row.timestamp_ms, 800, 500,
                   {name: Landmark(point.x, point.y, point.visibility)
                    for name in ("hip", "knee", "ankle") if (point := getattr(row.left, name)) is not None},
                   {})
        for row in frames_for()
    )


def cases():
    return (
        Case("squat", "side_unloaded_squat_v1", squat_frames(), 1, "projected_knee_angle_min", 100, "bottom", 600),
        Case("lunge", "side_unloaded_lunge_v1", tuple(lunge_frames("left")), 1, "lead_knee_min", 90, "bottom", 820),
        Case("running", "side_running_v1", tuple(running_frames()), 9, "trunk_inclination_max",
             degrees(atan2(.03, .205)), "toe_off", LEFT.first_contact_ms + LEFT.stance_ms),
        Case("jump", "side_jump_v1", tuple(jump_frames()), 1, "knee_flexion_at_landing", 0, "landing", LANDING_MS),
        Case("deadlift", "side_unloaded_deadlift_v1", tuple(hinge_frames()), 1, "hip_angle_min",
             180 - degrees(atan2(.20, .10) + atan2(.05, .14)), "setup", 0),
    )


def numeric_angle(result, name):
    values = (*result.measurements, *(m for observation in result.observations for m in observation.measurements))
    return next(metric.value for metric in values if metric.name == name)
