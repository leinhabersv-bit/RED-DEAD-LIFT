# P1.13 FATIGUE-SENSE

Analyze one synthetic capture and one movement-specific feature. The source
provides completed repetition or cycle indices, observed elapsed timestamps
and eligible measurements. Support includes durations, projected angles and
ranges, native phase durations, CHAIN-X onset lags and ASYM-X stance differences.
At least six comparable samples supply disjoint three-sample early and late
windows. This six-sample floor is an engineering choice for synthetic evaluation.
Visible gaps in indices, non-increasing times, missing metrics
within the observed series and poor tracking withhold the trend. The analyzer
does not fill missing repetitions. A completely unobserved repetition cannot
always be identified from accepted source evidence.

Use median late minus median early for signed change, its magnitude for
absolute change, and 100 times signed change divided by the positive early
median for declared ratio-scale durations. Zero references and unsuitable
scales withhold percentage. Inclusive quartile interpolation gives early
and late IQR. The Theil–Sen estimator here is the median of all pairwise
slopes, calculated once per repetition index and once per elapsed second.
Direction requires agreement between the repetition slope and window change.
Retain outliers in the evidence. A robust late departure reaches magnitude
three relative to early median/MAD. With zero MAD, report direct departures
from the center without standardization. Adjacent departures in the same
direction are sustained. Other departures are isolated.

For the authored sequence 100, 110, 120, 130, 140, 150 ms at 0, 1, 2, 4, 5 and
6 seconds, the early and late medians are 110 and 140 ms. The +30 ms change is
+27.27%, with slopes of +10 ms/repetition and +8 ms/second. A single 800 ms
outlier after five 100 ms observations yields stable median and slope with
an isolated deviation. A separate sustained-departure fixture verifies the
run rule. These are engineering observations of movement variation, with
confidence unset. Physiological fatigue and improvement or deterioration
labels are outside the feature.

An optional compatible BIO-TWIN baseline compares the current late-window
median with historical late-window medians. Each reference uses the same
feature and window, and retains its baseline revision and original observation
IDs. Frozen baselines remain fixed. No output confers coaching authority or
overrides pain escalation or P2 safety restrictions.
