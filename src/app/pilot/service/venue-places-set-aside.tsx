"use client";
import type {SetAsideResult} from "@/domains/custody/venue-place-recovery";
import {AskFirst,ResultLine} from "./ask-first";

/**
 * A kept place change stops every pour, and nothing else can end it once it can't be sent or can't be read. This offers
 * to set it aside, after asking. It shows nothing of the change; whoever draws it knows which stored text it stands for.
 */
export function SetAside({sending,disabled=false,onAsk,onSetAside}:{/** A send is still waiting for its answer. */sending:boolean;disabled?:boolean;onAsk:()=>void;onSetAside:()=>void}){
 return <AskFirst ask="Set this place change aside" yes="Yes, set it aside" no="Keep it" disabled={disabled||sending} onAsk={onAsk} onYes={onSetAside}>
  <p>A place change is still kept on this device, and it holds up pours. It can’t be sent from here now. Setting it aside leaves any room or move that was already recorded as it is. If it can’t be read, or came from another tab, a copy stays in this browser.</p>
  {sending&&<p>It is still being sent. Wait for the answer first.</p>}
 </AskFirst>;
}
const WORDS:Record<SetAsideResult,string>={
 done:"The place change was set aside. Pours can go on.",
 changed:"Nothing was set aside. What this device keeps was changed in another tab, so this page read it again.",
 failed:"This device couldn’t set it aside. It is still kept. Try again, or reload the page.",
};
export function SetAsideOutcome({result}:{result:SetAsideResult}){return <ResultLine role={result==="done"?"status":"alert"}>{WORDS[result]}</ResultLine>;}
