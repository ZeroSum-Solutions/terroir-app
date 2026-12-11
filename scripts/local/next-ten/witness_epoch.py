"""Explicit observer epoch dispatch. A failed route never falls through."""
import witness_original as original
import witness_protocol as p
import witness_ready as ready

SOURCE_FILES = ('scripts/local/next-ten/witness_epoch.py', *original.SOURCE_FILES, *ready.SOURCE_FILES)


def validate_spec(spec, *, expected_epoch):
    p.enum(expected_epoch, ('prefixture', 'ready'))
    if expected_epoch == 'prefixture':
        p.exact(spec, ('version','epoch','original'))
        p.require(type(spec['version']) is int and spec['version'] == 2 and spec['epoch'] == 'prefixture', 'TYPE')
        return {'version':2,'epoch':'prefixture','original':original.validate_spec(spec['original'])}
    return ready.validate_spec(spec)


def preservation_input(spec, *, target, expected_epoch):
    checked = validate_spec(spec, expected_epoch=expected_epoch)
    builder = original.preservation_input if expected_epoch == 'prefixture' else ready.preservation_input
    return builder(checked['original'] if expected_epoch == 'prefixture' else checked, target=target)


def preservation_result(raw, *, spec, expected_epoch):
    checked = validate_spec(spec, expected_epoch=expected_epoch)
    parser = original.preservation_result if expected_epoch == 'prefixture' else ready.preservation_result
    return parser(raw, spec=checked['original'] if expected_epoch == 'prefixture' else checked)


def compare_results(i0, i1, *, spec, expected_epoch):
    before = preservation_result(p.canonical(i0), spec=spec, expected_epoch=expected_epoch)
    after = preservation_result(p.canonical(i1), spec=spec, expected_epoch=expected_epoch)
    p.require(p.canonical(before) == p.canonical(after), 'HASH')
    return after


def preservation_input_for_source(spec, *, target, expected_epoch, source_reader):
    p.require(callable(source_reader), 'TYPE')
    checked = validate_spec(spec, expected_epoch=expected_epoch)
    if expected_epoch == 'prefixture':
        from witness_preservation_sql import prefixture_input
        return prefixture_input(checked['original'], target=target, source_reader=source_reader)
    return ready.preservation_input_for_source(checked, target=target, source_reader=source_reader)


def preservation_result_for_source(raw, *, spec, expected_epoch, source_reader):
    p.require(callable(source_reader), 'TYPE')
    checked = validate_spec(spec, expected_epoch=expected_epoch)
    if expected_epoch == 'prefixture': return original.preservation_result(raw, spec=checked['original'])
    return ready.preservation_result_for_source(raw, spec=checked, source_reader=source_reader)


def compare_results_for_source(i0, i1, *, spec, expected_epoch, source_reader):
    before = preservation_result_for_source(p.canonical(i0), spec=spec,
        expected_epoch=expected_epoch, source_reader=source_reader)
    after = preservation_result_for_source(p.canonical(i1), spec=spec,
        expected_epoch=expected_epoch, source_reader=source_reader)
    p.require(p.canonical(before) == p.canonical(after), 'HASH')
    return after
