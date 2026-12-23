"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {PressButton} from "@/components/terroir-ui/press-button";

/**
 * The way out of an edit this device couldn't keep. Its own controls sit inside parts a failed access check can hide, so
 * this is drawn outside them and names no sale. It asks first, and puts the focus on what is there next.
 */
export function useSalesDiscardWay(){
 const[held,setHeld]=useState(false),[step,setStep]=useState<"idle"|"asking"|"done">("idle"),discard=useRef<(()=>void)|null>(null);
 const ask=useRef<HTMLButtonElement>(null),cancel=useRef<HTMLButtonElement>(null),result=useRef<HTMLParagraphElement>(null),moved=useRef(false);
 const go=(next:typeof step)=>{moved.current=true;setStep(next);};
 // The result appears once the edit has gone, a render after the step changed, so the focus waits for what it names.
 useEffect(()=>{const target=moved.current?{idle:ask,asking:cancel,done:result}[step].current:null;if(!target)return;moved.current=false;target.focus();},[step,held]);
 const registerDiscard=useCallback((drop:(()=>void)|null)=>{discard.current=drop;},[]);
 const onHeld=useCallback((value:boolean)=>{setHeld(value);setStep(now=>value?(now==="done"?"idle":now):now==="asking"?"idle":now);},[]);
 const way=held?<div className="space-y-xs"><p>An edit to a sales record is still unsent, and this device couldn’t keep it. Discarding it changes nothing that was saved or sent.</p>
  {step==="asking"?<><PressButton ref={cancel} onClick={()=>go("idle")}>Cancel</PressButton><PressButton onClick={()=>{discard.current?.();go("done");}}>Yes, discard the edit</PressButton></>:<PressButton ref={ask} onClick={()=>go("asking")}>Discard the unsent sales edit</PressButton>}</div>
  :step==="done"?<p ref={result} tabIndex={-1} role="status" className="focus-ring">The unsent sales edit was discarded.</p>:null;
 return{way,onHeld,registerDiscard};
}
