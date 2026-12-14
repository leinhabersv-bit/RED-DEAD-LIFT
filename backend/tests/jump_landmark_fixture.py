"""Independent synthetic phase anchors sampled from explicit image keyframes."""

from app.movement.pose_processing import ImageFrame, Landmark

TAKEOFF_MS = 420
LANDING_MS = 740


def jump_frames(*, offset=0, mirror=False, preparation_depth=0.12, landing_depth=0.10,
                times=None):
    # Entries are time, hip y, deck-relative foot clearance, and knee x.
    knots = (
        (0, .40, 0, .46), (160, .40, 0, .46),
        (320, .40 + preparation_depth, 0, .55), (400, .39, .008, .46),
        (TAKEOFF_MS, .34, .06, .46), (580, .24, .18, .46),
        (720, .37, .06, .46), (LANDING_MS, .40, 0, .46),
        (860, .40 + landing_depth, 0, .56), (1040, .40, 0, .46),
        (1300, .40, 0, .46),
    )
    frames = []
    for time in times if times is not None else range(0, 1300, 20):
        a, b = next((a, b) for a, b in zip(knots, knots[1:]) if a[0] <= time < b[0])
        fraction = (time - a[0]) / (b[0] - a[0])
        hip, lift, knee_x = (x + (y - x) * fraction for x, y in zip(a[1:], b[1:]))
        ankle = .80 - lift
        def side(dx):
            joints = {
                "shoulder": (.46, hip - .20), "hip": (.46, hip),
                "knee": (knee_x, (hip + ankle) / 2), "ankle": (.46, ankle),
                "heel": (.44, .84 - lift), "foot_index": (.50, .84 - lift),
            }
            return {j: Landmark(1 - (x + dx) if mirror else x + dx, y, 1) for j, (x, y) in joints.items()}
        frames.append(ImageFrame(time + offset, 600, 600, side(0), side(.025)))
    return frames
