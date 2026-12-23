import { adviceLabelBinding,type AdviceScope,type AdviceCandidate,type AdviceRequest,type AssertionRequest } from "./contract";
export const id=(n:number)=>`10000000-0000-4000-8000-${n.toString().padStart(12,"0")}`;
export const scope:AdviceScope={actorUserId:id(1),actorId:id(2),tenantId:id(3),venueId:id(4)};
export const facts={grapes:["Syrah"],style:"red" as const,sweetness:"dry" as const,body:"full" as const};
export const candidate:AdviceCandidate={packageId:id(5),producerName:"Owner label producer",wineName:"Owner label wine",vintageKind:"year",vintageYear:2020,volumeMl:750,packageKind:"bottle",sealedPackages:2,openBottles:1,evidence:[{assertionId:id(6),packageId:id(5),sourceKind:"owner_tasting",sourceRef:"Private source location omitted from model",observedAt:"2026-10-10T12:00:00Z",recordedAt:"2026-10-11T12:00:00Z",facts}]};
export const request:AdviceRequest={scope,requestId:id(7),task:"pairing",query:"Dinner preference, no strong tannins",consent:true,consentVersion:"wine-advice-private-v1",context:[{packageId:candidate.packageId,assertionIds:[id(6)],labelBinding:adviceLabelBinding(candidate)}]};
export const assertion:AssertionRequest={scope,operationKey:id(8),command:{version:1,packageId:id(5),sourceKind:"owner_tasting",sourceRef:"My dated tasting",observedAt:"2026-10-10T12:00:00Z",rights:"owner-provided",consent:true,facts}};
export const receipt={version:1 as const,kind:"wine_fact_assertion" as const,operationKey:id(8),tenantId:id(3),venueId:id(4),actorId:id(2),assertionId:id(9),recordedAt:"2026-10-11T12:00:00Z",replayed:false};
