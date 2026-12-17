"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { workspaceHref, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { LensStock } from "../service/lens-stock";
import { loadProposals } from "../today/today-api";

function DeliveryLink({context}: {context: Extract<WorkspaceContext,{kind:"business"}>}) {
  const {tenantId:businessId,venueId}=context;
  const [count,setCount]=useState<number|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    void loadProposals({businessId,venueId},controller.signal).then(result=>{
      if(!controller.signal.aborted && result.kind==="loaded" && result.scope.businessId===businessId && result.scope.venueId===venueId)
        setCount(result.proposals.filter(item=>item.status==="pending").length);
    },()=>{ /* An aborted scope no longer owns this brief. */ });
    return ()=>controller.abort();
  },[businessId,venueId]);
  const href=workspaceHref("/pilot/today",context);
  return <Link className="lens-action focus-ring" href={href} onClick={event=>{if(!requestWorkspaceNavigation(href))event.preventDefault();}}>
    <span>Review deliveries</span><strong>{count===null?"Today":count+" waiting"} →</strong>
  </Link>;
}

export function LensBrief({context}:{context:WorkspaceContext}){
  if(context.kind!=="business")return null;
  const {capabilities,tenantId,venueId}=context;
  return <div className="grid gap-md">
    {(capabilities.receive||capabilities.correct)&&<DeliveryLink context={context}/>}
    <StockWorkspaceLoader initialScope={{businessId:tenantId,venueId}}>
      {(data,refresh,state)=>state==="current"?<LensStock data={data} refresh={refresh}/>:null}
    </StockWorkspaceLoader>
  </div>;
}
