"""Fixed219 worker commands. No artifacts select a program or SQL/argv."""
import witness_commands as c
import witness_protocol as p

SOURCE_FILES=('scripts/local/next-ten/witness_broker_program.py',)
STANDARD=(tuple(f'U1_{n:04}' for n in range(152,169))
          +tuple(f'D1_{n:04}' for n in range(168,151,-1))
          +tuple(f'U2_{n:04}' for n in range(152,169)))
BOUNDARIES={'U1_0163':'W163','U1_0168':'W168_U1','D1_0164':'W163_D5','D1_0152':'W123_D12','U2_0168':'W168_U2'}
BOUNDARY_PHASES={'W123':'FOUNDATION123','W163':'UP12','W168_U1':'UP5','W163_D5':'DOWN5',
 'W123_D12':'DOWN12','W168_U2':'REAPPLY5','W168_U2_READBACK':'FINAL_READBACK','W_PRESENT_READBACK':'PRESENT_READBACK'}


def program():
    result=[]
    def add(mode,phase,prefix,target):result.append((mode,phase,prefix,target))
    def catalog(stage):add('installed_catalog' if stage in ('I0','I1') else 'catalog',
        stage if stage in ('I0','I1') else BOUNDARY_PHASES.get(stage,stage[2:]),'capture:'+stage,
        'installed' if stage in ('I0','I1') else 'witness')
    add('installed_identity','INSTALLED_IDENTITY','phase:INSTALLED_IDENTITY',None)
    add('installed_preservation','I0','capture:I0:preservation','installed');catalog('I0')
    add('native','FOUNDATION123','phase:FOUNDATION123',None)
    add('identity','BOOTSTRAP_IDENTITY','phase:BOOTSTRAP_IDENTITY',None);catalog('W123')
    add('history','FOUNDATION_HISTORY','phase:FOUNDATION_HISTORY','witness')
    p.require(set(STANDARD)=={phase for phase in c.MUTATIONS if not phase.startswith('P')},'SOURCE')
    for phase in STANDARD:
        add('mutation',phase,'phase:'+phase,'witness');catalog('W_'+phase)
        if phase in BOUNDARIES:catalog(BOUNDARIES[phase])
    catalog('W168_U2_READBACK')
    for phase in p.PRESENT_PHASE_IDS:
        add('mutation',phase,'phase:'+phase,'witness');catalog('W_'+phase)
    catalog('W_PRESENT_READBACK');add('history','FINAL_HISTORY','phase:FINAL_HISTORY','witness')
    add('installed_preservation','I1','capture:I1:preservation','installed');catalog('I1')
    p.require(len(result)==219 and len({item[2] for item in result})==219,'SOURCE')
    return tuple(result)
