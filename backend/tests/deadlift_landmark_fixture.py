"""Authored bottom-start hinge poses sampled at 50 Hz by default."""

from app.movement.pose_processing import ImageFrame, Landmark

BOTTOM = ((.62, .48), (.42, .58), (.47, .72), (.45, .88))
UPRIGHT = ((.45, .28), (.45, .48), (.45, .68), (.45, .88))


def hinge_frames(*, offset=0, mirror=False, depth=0., times=None):
    shoulder, hip, knee, ankle = BOTTOM
    bottom = ((shoulder[0], shoulder[1] + depth), hip, knee, ankle)
    keys = ((0, bottom), (180, bottom), (500, UPRIGHT), (700, UPRIGHT),
            (1020, bottom), (1280, bottom))
    result = []
    for t in times if times is not None else range(0, 1280, 20):
        (a, before), (b, after) = next((x,y) for x,y in zip(keys, keys[1:]) if x[0] <= t < y[0])
        f = (t-a)/(b-a)
        points = [(x+(xx-x)*f, y+(yy-y)*f) for (x,y),(xx,yy) in zip(before,after,strict=True)]
        def side(dx):
            return {joint: Landmark(1-x-dx if mirror else x+dx,y,1)
                    for joint,(x,y) in zip(("shoulder","hip","knee","ankle"),points,strict=True)}
        result.append(ImageFrame(t+offset,600,600,side(0),side(.02)))
    return result
