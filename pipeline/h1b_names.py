"""Company-name normalization shared by the H-1B download and the H-1B match.

"Acme Robotics, Inc." and "ACME ROBOTICS INC" both become "ACME ROBOTICS".
Only formatting and legal suffixes are removed; words that tell companies apart stay,
so the match stays conservative (a missed match is better than a wrong one).
"""
import re

SUFFIXES = {
    "INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "LLC", "LC", "LTD", "LIMITED",
    "LP", "LLP", "LLLP", "PLLC", "PC", "PBC", "PLC", "NA", "USA", "US", "THE",
}


def normalize(name):
    s = (name or "").upper().replace("&", " AND ")
    s = re.sub(r"\bD/?B/?A\b.*$", " ", s)            # drop "d/b/a Other Name"
    s = re.sub(r"\([^)]*\)", " ", s)                  # drop "(US)", "(Delaware)"
    s = re.sub(r"\b([A-Z])\.\s?(?=[A-Z]\b)", r"\1", s)  # "L.L.C." -> "LLC", "P.B.C." -> "PBC"
    s = re.sub(r"[^A-Z0-9 ]+", " ", s)
    words = s.split()
    # strip legal suffixes at the end (and a leading "THE")
    while words and words[-1] in SUFFIXES:
        words.pop()
    if words and words[0] == "THE":
        words = words[1:]
    return " ".join(words)
