from app.services.detection.engine import _RENAME
from app.services.retrieval.query_parser import LABEL_FR


def test_voc_style_names_are_reworded() -> None:
    for raw, spoken in {
        "tvmonitor": "screen",
        "diningtable": "table",
        "pottedplant": "plant",
        "sofa": "couch",
        "motorbike": "motorcycle",
    }.items():
        assert _RENAME[raw] == spoken


def test_reworded_names_have_a_french_word() -> None:
    for spoken in {"screen", "table", "plant", "couch", "motorcycle", "phone"}:
        assert spoken in LABEL_FR
