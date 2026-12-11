"""Bounded JSON wire primitives; no transport, runtime, fixture or authority access."""
from fractions import Fraction
import json
import math
import re

MAX_SAFE = 9007199254740991
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', re.I)


def check(condition, code='wire_schema_invalid'):
    if not condition:
        raise AssertionError(code)


def string(value, minimum=0, maximum=16 * 1024 * 1024):
    check(type(value) is str)
    check(minimum <= len(value.encode('utf-16-le', 'surrogatepass')) // 2 <= maximum)
    return value


def number(value, minimum=0, maximum=MAX_SAFE, *, wire_integer=False):
    check(type(value) in (int, float) and (not wire_integer or type(value) is int))
    check(minimum <= value <= maximum)
    check((type(value) is int or math.isfinite(value)) and value == int(value))
    return int(value)


def boolean(value):
    check(type(value) is bool)
    return value


def literal(expected):
    def parse(value):
        if type(expected) in (int, float):
            number(value, expected, expected)
        else:
            check(type(value) is type(expected) and value == expected)
        return expected
    return parse


def enum(*values):
    def parse(value):
        string(value)
        check(value in values)
        return value
    return parse


def uuid(value, lower=True):
    check(type(value) is str and UUID.fullmatch(value) is not None)
    return value.lower() if lower else value


def nullable(parser):
    return lambda value: None if value is None else parser(value)


def array(parser, minimum=0, maximum=100):
    def parse(value):
        check(type(value) is list and minimum <= len(value) <= maximum)
        return [parser(item) for item in value]
    return parse


def object_schema(fields, optional=(), *, strip=False):
    def parse(value):
        check(type(value) is dict and set(fields) - set(optional) <= set(value))
        check(strip or set(value) <= set(fields))
        return {key: parser(value[key]) for key, parser in fields.items() if key in value}
    return parse


def digest(value):
    check(type(value) is str and re.fullmatch('[0-9a-f]{64}', value) is not None)
    return value


def datetime_string(value):
    string(value, 1, 128)
    pattern = (r'([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})'
               r'(?::([0-9]{2})(?:\.([0-9]+))?)?(Z|[+-][0-9]{2}:[0-9]{2})')
    match = re.fullmatch(pattern, value)
    check(match is not None)
    year, month, day, hour, minute = map(int, match.groups()[:5])
    second = int(match[6] or 0)
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    days = (31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
    check(1 <= month <= 12 and 1 <= day <= days[month - 1])
    check(hour <= 23 and minute <= 59 and second <= 59)
    zone = match[8]
    if zone != 'Z':
        check(int(zone[1:3]) <= 23 and int(zone[4:]) <= 59)
    return value


def instant(value):
    datetime_string(value)
    date, rest = value.split('T')
    year, month, day = map(int, date.split('-'))
    zone = rest[-6:] if rest[-1] != 'Z' else 'Z'
    time = rest[:-len(zone)].split(':')
    seconds = Fraction(time[2]) if len(time) == 3 else Fraction(0)
    # Proleptic Gregorian integer days, including year0000. No float/microsecond loss.
    year -= month <= 2
    era = year // 400
    yoe = year - era * 400
    doy = (153 * (month + (-3 if month > 2 else 9)) + 2) // 5 + day - 1
    total_days = era * 146097 + yoe * 365 + yoe // 4 - yoe // 100 + doy
    offset = 0 if zone == 'Z' else (int(zone[1:3]) * 60 + int(zone[4:])) * (1 if zone[0] == '+' else -1)
    return total_days * 86400 + int(time[0]) * 3600 + int(time[1]) * 60 + seconds - offset * 60


def typed_json_equal(left, right):
    if type(left) in (int, float) and type(right) in (int, float):
        return (type(left) is int or math.isfinite(left)) and (type(right) is int or math.isfinite(right)) and left == right
    if type(left) is not type(right):
        return False
    if type(left) is dict:
        return set(left) == set(right) and all(typed_json_equal(left[k], right[k]) for k in left)
    if type(left) is list:
        return len(left) == len(right) and all(typed_json_equal(a, b) for a, b in zip(left, right))
    return left == right


def stringify(value):
    if value is None:
        return 'null'
    if type(value) is bool:
        return 'true' if value else 'false'
    if type(value) in (int, float):
        return str(number(value, -MAX_SAFE, MAX_SAFE))
    if type(value) is str:
        normalized = value.encode('utf-16-le', 'surrogatepass').decode('utf-16-le', 'surrogatepass')
        raw = json.dumps(normalized, ensure_ascii=False)
        return re.sub('[\ud800-\udfff]', lambda m: '\\u%04x' % ord(m[0]), raw)
    if type(value) is list:
        return '[' + ','.join(stringify(item) for item in value) + ']'
    check(type(value) is dict and all(type(key) is str for key in value))
    return '{' + ','.join(stringify(key) + ':' + stringify(item) for key, item in value.items()) + '}'
