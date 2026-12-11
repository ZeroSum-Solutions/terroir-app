"""Pure receiving private read schema; no transport, credentials or runtime access."""
import importlib.util
from fractions import Fraction
from pathlib import Path
import re

spec=importlib.util.spec_from_file_location('private_read_wire',Path(__file__).with_name('auth_http_wire.py'))
w=importlib.util.module_from_spec(spec);spec.loader.exec_module(w)
t=w.t
U=lambda value:t.uuid(value,lower=False)
I=w.c.I
S=t.string
SCOPE=t.object_schema(dict.fromkeys(('actorUserId','businessId','venueId'),U))
TRIM='\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
CURRENCIES={'USD':2,'EUR':2,'GBP':2,'CAD':2,'AUD':2,'JPY':0,'KWD':3}


def quantity(value):
    """Number(string) for bounded draft quantities, compared without float rounding."""
    text=value.strip(TRIM)
    if text=='':return Fraction(0)
    if re.fullmatch('0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+',text):return Fraction(int(text,0))
    t.check(re.fullmatch(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?',text) is not None)
    # At most ten input characters; refuse an allocation-heavy exponent before Fraction.
    exponent=re.search('[eE]([+-]?[0-9]+)$',text)
    t.check(exponent is None or abs(int(exponent[1]))<=400)
    return Fraction(text)


def cost(amount,currency):
    text=amount.strip(TRIM)
    if text=='':return None
    t.check(re.fullmatch(r'[0-9]+(?:\.[0-9]+)?',text) is not None)
    whole,_,fraction=text.partition('.');exponent=CURRENCIES[currency]
    t.check(len(fraction)<=exponent and not (exponent==0 and '.' in text))
    minor=int(whole+fraction.ljust(exponent,'0'));t.check(minor<=9223372036854775807)
    return {'costMinor':str(minor),'currency':currency,'basis':'per_package'}


def candidate(value):
    return t.object_schema({**dict.fromkeys(('approvalId','packageId'),U),
        'producerName':lambda v:S(v,0,1000),'wineName':lambda v:S(v,0,1000),
        'vintageKind':t.enum('unknown','non_vintage','year'),'vintageYear':t.nullable(I(-t.MAX_SAFE,t.MAX_SAFE)),
        'packageKind':lambda v:S(v,0,100),'volumeMl':I(50,30000),'countryCode':t.nullable(S),
        'canonicalIdentity':lambda v:S(v,0,2000)})(value)


def record(value):
    draft=t.object_schema({'version':t.literal(2),'scope':SCOPE,'query':lambda v:S(v,0,200),
        'packageCount':lambda v:S(v,0,10),'sourceRef':lambda v:S(v,0,400),
        'attempt':t.nullable(t.object_schema({'candidate':candidate,'operationKey':U})),
        'costAmount':lambda v:S(v,0,24),'costCurrency':t.enum(*CURRENCIES),'costConfirmed':t.boolean})
    def submission(raw):
        t.check(type(raw) is dict)
        result=w.c.receiving_submission(raw)
        t.check('cost' in result and 'costRecord' not in result)
        return result
    result=t.object_schema({'version':t.literal(1),'id':U,'revision':I(1,2147483647),
        'state':t.enum('draft','prepared','recorded','abandoned'),'scope':SCOPE,'draft':draft,
        'submission':t.nullable(submission)})(value)
    d=result['draft'];s=result['submission'];t.check(t.typed_json_equal(result['scope'],d['scope']))
    if result['state'] in ('prepared','recorded'):
        t.check(d['attempt'] is not None and d['costConfirmed'] is True and s is not None)
        c=d['attempt']['candidate']
        expected={'expectedActorUserId':result['scope']['actorUserId'],'operationKey':d['attempt']['operationKey'],
            'approvalId':c['approvalId'],'packageId':c['packageId'],'packageVolumeMl':c['volumeMl'],
            'sourceRef':d['sourceRef'].strip(TRIM),'cost':cost(d['costAmount'],d['costCurrency'])}
        t.check(all(t.typed_json_equal(s[k],v) for k,v in expected.items()) and quantity(d['packageCount'])==s['packageCount'])
    else:t.check(s is None)
    return result


def envelope(value):
    result=t.object_schema({'scope':SCOPE,'record':t.nullable(record)})(value)
    if result['record'] is not None:t.check(t.typed_json_equal(result['scope'],result['record']['scope']))
    return result
