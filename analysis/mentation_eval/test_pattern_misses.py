"""Unit tests for pattern_misses.py geometry and rate helpers.

Usage: .venv/bin/python test_pattern_misses.py
"""

from __future__ import annotations

import numpy as np

import pattern_misses as pm


def main() -> None:
    # Segment crossing unit box [2, 3] x [1, 2] horizontally from left to right.
    assert pm.segment_hits_box(1.2, 1.5, 3.1, 1.5, 2.0, 1.0, 3.0, 2.0) is True
    # Segment stopping short of the box (approaching from right, never entering [2,3]).
    assert pm.segment_hits_box(3.8, 1.5, 3.1, 1.5, 2.0, 1.0, 3.0, 2.0) is False
    # Segment starting inside the box and exiting across the right border.
    assert pm.segment_hits_box(2.5, 1.5, 3.05, 1.5, 2.0, 1.0, 3.0, 2.0) is True
    # Diagonal segment passing strictly outside the corner.
    assert pm.segment_hits_box(1.0, 1.5, 2.5, 0.4, 2.0, 1.0, 3.0, 2.0) is False
    # Diagonal segment grazing inside the corner.
    assert pm.segment_hits_box(1.5, 1.8, 2.5, 0.8, 2.0, 1.0, 3.0, 2.0) is True
    # Zero-length chord inside vs outside box.
    assert pm.segment_hits_box(2.5, 1.5, 2.5, 1.5, 2.0, 1.0, 3.0, 2.0) is True
    assert pm.segment_hits_box(3.2, 1.5, 3.2, 1.5, 2.0, 1.0, 3.0, 2.0) is False

    # Empty and non-empty rate_with_ci.
    rng = np.random.default_rng(1)
    assert pm.rate_with_ci([], [], rng) == {"n": 0, "count": 0, "rate": None, "rate95": None}
    res = pm.rate_with_ci([1, 2, 3, 4], [True, True, False, True], rng)
    assert res["n"] == 4 and res["count"] == 3 and abs(res["rate"] - 0.75) < 1e-12
    assert 0.0 <= res["rate95"][0] <= res["rate"] <= res["rate95"][1] <= 1.0
    print("test_pattern_misses: ok")


if __name__ == "__main__":
    main()
