# Initialize shared reading preferences from Live Captions

On upgrade, use the effective Live Captions sizes, colors and filtering thresholds for every shared reading preference, even when another view was customized. Preserve relative size by accounting for the caption font size and reading scale together. Initialize once so later edits survive restarts.

Each view keeps independent Pinyin and Hán Việt visibility. Keep nonshared controls, credentials, vocabulary, Known Words and history intact. This trades per-view styling for one predictable place to adjust the same reading aids.
