"use client";
import {useEffect,useRef,useState} from "react";
import {PressButton} from "@/components/terroir-ui/press-button";
import {keptVenuePlace,setAsideVenuePlace} from "@/domains/custody/venue-place-recovery";
import type {CustodyScope} from "@/domains/custody/contract";

/**
 * A place change with no answer stops every pour, and sending it again is refused once its permission is gone, so
 * nothing else can end it. The same goes for an unsent draft or a record this device can't read, once the places
 * screen can't be reached. This sets it aside, after asking. It shows nothing of the change and sends nothing; the
 * stock is read again so pours can go on. What is set aside is exactly what was stored when this appeared.
 */
export function SetAside({actorUserId,scope,onSetAside}:{actorUserId:string;scope:CustodyScope;onSetAside:()=>void}){
 const[kept]=useState(()=>keptVenuePlace(actorUserId,scope)),[step,setStep]=useState<"idle"|"asking"|"done">("idle"),[failed,setFailed]=useState(false);
 // Each step replaces the buttons, so the focus goes to what is there next.
 const ask=useRef<HTMLButtonElement>(null),keep=useRef<HTMLButtonElement>(null),result=useRef<HTMLParagraphElement>(null),moved=useRef(false);
 const go=(next:typeof step)=>{moved.current=true;setStep(next);};
 useEffect(()=>{if(!moved.current)return;moved.current=false;({idle:ask,asking:keep,done:result})[step].current?.focus();},[step]);
 if(step!=="done"&&!kept?.held)return null;
 if(step==="done")return <p ref={result} tabIndex={-1} role="status" className="focus-ring">The place change was set aside. Pours can go on.</p>;
 function confirm(){if(setAsideVenuePlace(actorUserId,scope,kept?.raw??null)){go("done");onSetAside();return;}setFailed(true);}
 return <div className="space-y-xs"><p>A place change that was never confirmed, or one that wasn’t sent, is still kept on this device, and it holds up pours. It can’t be sent from here now. Setting it aside leaves any room or move that was already recorded as it is.</p>
  {failed&&<p role="alert">This device couldn’t set it aside. Reload the page and try again.</p>}
  {step==="asking"?<><PressButton ref={keep} onClick={()=>go("idle")}>Keep it</PressButton><PressButton onClick={confirm}>Yes, set it aside</PressButton></>:<PressButton ref={ask} onClick={()=>go("asking")}>Set this place change aside</PressButton>}</div>;
}
