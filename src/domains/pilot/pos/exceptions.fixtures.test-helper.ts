import { workspace, observation, event, id } from "./fixtures.test-helper";
import type { PosWorkspace } from "./contract";
export function exceptionWorkspace(): PosWorkspace {
  const sale = (n:number, patch:Partial<PosWorkspace["observations"][number]> = {}): PosWorkspace["observations"][number] => ({...observation,id:id(n),sourceEventId:`Sale-${n}`,sourceRef:"PRIVATE_RAW_SOURCE_SENTINEL",...patch});
  return {...workspace,
    packages:[workspace.packages[0],{...workspace.packages[0],packageId:id(17)}],
    observations:[sale(101),sale(102),sale(103),sale(104,{financialStatus:"void"}),sale(105,{financialStatus:"refund"}),sale(106,{sourceEventId:"Opaque",sourceRevision:"z"}),sale(107,{sourceEventId:"Opaque",sourceRevision:"10",recordedAt:"2026-10-12T12:00:00Z"}),sale(108,{packageId:id(17)})],
    events:[{...event,id:id(201)},{...event,id:id(202),undone:true},{...event,id:id(203)},{...event,id:id(204),undone:true},{...event,id:id(205),packageId:id(17)}],
    links:[{id:id(301),observationId:id(102),physicalEventId:id(201),linkedAt:observation.recordedAt},{id:id(302),observationId:id(103),physicalEventId:id(202),linkedAt:observation.recordedAt}],
  };
}
