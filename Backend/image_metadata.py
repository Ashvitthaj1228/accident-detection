from datetime import datetime, timedelta, timezone

from PIL import ExifTags


DATETIME_ORIGINAL = 36867
DATETIME_DIGITIZED = 36868
OFFSET_TIME_ORIGINAL = 36881


def _parse_offset(value):
    if not isinstance(value, str) or len(value) != 6 or value[0] not in "+-":
        return None
    try:
        hours = int(value[1:3])
        minutes = int(value[4:6])
    except ValueError:
        return None
    if value[3] != ":" or hours > 23 or minutes > 59:
        return None
    delta = timedelta(hours=hours, minutes=minutes)
    return timezone(delta if value[0] == "+" else -delta)


def extract_capture_time(image):
    try:
        exif = image.getexif()
        exif_ifd = exif.get_ifd(ExifTags.IFD.Exif)
    except (AttributeError, KeyError, TypeError, ValueError):
        exif = {}
        exif_ifd = {}

    raw_value = exif_ifd.get(DATETIME_ORIGINAL)
    source = "EXIF DateTimeOriginal" if raw_value else None
    offset = exif_ifd.get(OFFSET_TIME_ORIGINAL)
    if not raw_value:
        raw_value = exif_ifd.get(DATETIME_DIGITIZED)
        source = "EXIF DateTimeDigitized" if raw_value else None
        offset = exif_ifd.get(36882)

    if isinstance(raw_value, bytes):
        raw_value = raw_value.decode("ascii", errors="replace")
    if not isinstance(raw_value, str) or not raw_value.strip():
        return {
            "original": None,
            "iso": None,
            "source": None,
            "timezone_known": False,
        }

    raw_value = raw_value.strip()
    result = {
        "original": raw_value,
        "iso": None,
        "source": source,
        "timezone_known": False,
    }
    try:
        parsed = datetime.strptime(raw_value, "%Y:%m:%d %H:%M:%S")
    except ValueError:
        return result

    parsed_offset = _parse_offset(offset)
    if parsed_offset is not None:
        parsed = parsed.replace(tzinfo=parsed_offset)
        result["timezone_known"] = True
    result["iso"] = parsed.isoformat(timespec="seconds")
    return result
