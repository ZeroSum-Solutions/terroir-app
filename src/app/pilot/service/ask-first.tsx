"use client";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {PressButton} from "@/components/terroir-ui/press-button";
import {useWorkspaceAllowed,useWorkspaceHidden} from "./workspace-access";

/** One button that asks before it acts. Each step replaces the buttons, so the focus goes to what is there next. */
export function AskFirst({children,ask,yes,no,disabled=false,onAsk,onYes}:{children:ReactNode;ask:string;yes:string;no:string;disabled?:boolean;/** A new try, so what came of the last one can go. */onAsk?:()=>void;onYes:()=>void}){
 const[asking,setAsking]=useState(false),first=useRef<HTMLButtonElement>(null),back=useRef<HTMLButtonElement>(null),moved=useRef(false);
 useEffect(()=>{if(!moved.current)return;moved.current=false;(asking?back:first).current?.focus();},[asking]);
 return <div className="space-y-xs">{children}
  {asking?<><PressButton ref={back} onClick={()=>{moved.current=true;setAsking(false);}}>{no}</PressButton><PressButton disabled={disabled} onClick={()=>{setAsking(false);onYes();}}>{yes}</PressButton></>
   :<PressButton ref={first} disabled={disabled} onClick={()=>{moved.current=true;setAsking(true);onAsk?.();}}>{ask}</PressButton>}</div>;
}

/**
 * What came of it. The button that was pressed is gone, so this takes the focus: once it can be seen, since an access
 * check may hide it at first, and only if the person hasn't put the focus somewhere else by then.
 */
export function ResultLine({children,role="status"}:{children:ReactNode;role?:"status"|"alert"}){
 const allowed=useWorkspaceAllowed(),hidden=useWorkspaceHidden(),line=useRef<HTMLParagraphElement>(null),taken=useRef(false);
 useEffect(()=>{if(taken.current||!line.current||line.current.closest("[hidden]"))return;taken.current=true;if(!document.activeElement||document.activeElement===document.body)line.current.focus();},[allowed,hidden]);
 return <p ref={line} tabIndex={-1} role={role} className="focus-ring">{children}</p>;
}

/**
 * The way out of an edit only this page holds, while an access check hides that edit's own controls. It names nothing of
 * the edit. It is on the page only until the check passes, so its result goes with it.
 */
export function DiscardWay({discard,ask,result,children}:{/** Null while there is nothing to discard. */discard:(()=>void)|null;ask:string;result:string;children:ReactNode}){
 const[done,setDone]=useState(false);
 if(done)return <ResultLine>{result}</ResultLine>;
 return discard?<AskFirst ask={ask} yes="Yes, discard the edit" no="Cancel" onYes={()=>{discard();setDone(true);}}>{children}</AskFirst>:null;
}
