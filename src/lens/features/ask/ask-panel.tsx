"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { motion } from "motion/react";
import { usePathname } from "@/lens/navigation";
import { Send, X } from "lucide-react";
import type { Card } from "@/lens/core/cards";
import { composeAnswer } from "@/lens/core/compose";
import { DEMO_YEAR } from "@/lens/core/fixtures";
import { drinkSoon, openBottles, wineById } from "@/lens/core/selectors";
import type { DemoState } from "@/lens/core/types";
import { DEMO_RESET_EVENT, demoNow, useDemoStore } from "@/lens/core/use-demo-store";
import { CardRenderer } from "@/lens/ui/card-renderer";
import { LensBead } from "@/lens/ui/photo";
import { Button, motionTransition, useReducedMotion } from "@/lens/ui/kit";
import { windowStatus } from "@/lens/features/collector/pick-rule";
import { matchIntent } from "./intents";
type Mode = "service" | "collector";

/** Collector: where the bottle to drink first is, and where the cellar's first bottle is. */
function cellarSuggestions(state: DemoState): string[] {
  const first = drinkSoon(state, DEMO_YEAR).find((bottle) => windowStatus(bottle.window, DEMO_YEAR) === "ready");
  return [first?.wineId, state.collector.bottles[0]?.wineId]
    .map((wineId) => wineById(wineId ?? "")).filter((wine) => wine !== undefined)
    .map((wine) => `Where is the ${wine.wineName}?`).filter((text, i, all) => all.indexOf(text) === i);
}

/** Service: the delivery's wine, what is open, a pour from the first open bottle. Collector: cellar questions only. */
export function suggestions(state: DemoState, mode: Mode = "service"): string[] {
  if (mode === "collector") return [...cellarSuggestions(state), "What should I drink soon?", "What goes with steak?"];
  const wine = wineById(state.delivery.lines[0]?.wineId ?? "");
  const open = openBottles(state)[0];
  return [
    wine ? `Where is the ${wine.wineName}?` : "What should I count?",
    "What is open?",
    open ? `Log a 150 ml pour from the open ${open.identity.wineName}` : "What should I count?",
  ].filter((text, i, all) => all.indexOf(text) === i);
}


export function AskPanel(){
 const path=usePathname();
 return <Questions key={path} mode={path.startsWith("/collector")?"collector":"service"}/>;
}
function Questions({mode}:{mode:Mode}){
 const {state,undoSecondsLeft}=useDemoStore();
 const reduced=useReducedMotion();
 const inputId=useId();
 const pillRef=useRef<HTMLButtonElement>(null);
 const [open,setOpen]=useState(false);
 const [text,setText]=useState("");
 const [shown,setShown]=useState<{question:string;n:number;cards:Card[]}|null>(null);
 function ask(question:string){
   if(!question.trim())return;
   const time=demoNow();
   setText("");
   setShown({question,n:(shown?.n??0)+1,cards:matchIntent(state,question,time,mode)??composeAnswer(state,question,time,mode)});
 }
 function close(){setOpen(false);setShown(null);requestAnimationFrame(()=>pillRef.current?.focus());}
 useEffect(()=>{
   function key(e:KeyboardEvent){if(open&&e.key==="Escape"&&!e.defaultPrevented)close();}
   window.addEventListener("keydown",key);
   window.addEventListener(DEMO_RESET_EVENT,close);
   return ()=>{window.removeEventListener("keydown",key);window.removeEventListener(DEMO_RESET_EVENT,close);};
 },[open]);
 const submit=(e:FormEvent)=>{e.preventDefault();ask(text);};
 const view=open?"typing":"closed";
 const shownCards=shown?.cards??[];
  return (
    <motion.section layout={!reduced} transition={motionTransition(reduced)} initial={false}
      animate={{ borderRadius: open ? "var(--radius-card)" : "var(--radius-pill)" }}
      data-state={view} aria-label="Ask Terroir"
      className="glass-float ask-island w-full min-w-0">
      {!open ? (
        <motion.button layoutId={reduced ? undefined : "ask-field"} ref={pillRef} type="button" data-testid="ask-pill" aria-expanded="false" onClick={() => setOpen(true)}
          className="flex min-h-12 w-full items-center gap-sm rounded-pill py-xs ps-xs pe-xs text-control font-medium text-ink-soft focus-ring">
          <LensBead />Ask or tell Terroir
          <span aria-hidden="true" className="ask-send"><Send size={18} strokeWidth={2} /></span>
        </motion.button>
      ) : (
        // layout="position" keeps the content at its own scale while the panel grows, so text never stretches.
        // The form is its own layout node: the panel grows upward from it, so it never moves while the answer arrives.
        <div className="grid min-w-0 gap-xs p-sm">
          <motion.div layout={reduced ? false : "position"} className="grid min-w-0 gap-xs">
          <div className="flex items-center justify-between gap-sm">
            <label htmlFor={inputId} className="font-display text-subheading tracking-tight text-ink">Ask or tell Terroir</label>
            <Button aria-label="Close ask" data-testid="ask-close" onClick={close} className="flex items-center justify-center border-transparent bg-transparent px-0"><X size={20} aria-hidden="true" /></Button>
          </div>
          {shown ? (
            <div key={shown.n} className="grid min-w-0 gap-xs">
              <p className="truncate text-body-sm text-ink-soft">{shown.question}</p>
              <div data-testid="ask-answer" aria-live="polite" className={`grid min-w-0 gap-sm overflow-y-auto overscroll-contain ${undoSecondsLeft > 0 ? "max-h-(--chrome-ask-answer-undo)" : "max-h-(--chrome-ask-answer)"}`}>
                {shownCards.map((card) => <CardRenderer key={card.id} card={card} />)}
              </div>
            </div>
          ) : null}

          <ul aria-label="Suggestions" className="-mx-sm flex min-w-0 gap-xs overflow-x-auto px-sm pb-3xs">
            {suggestions(state, mode).map((suggestion) => (
              <li key={suggestion} className="shrink-0">
                <Button data-testid="ask-suggestion" onClick={() => void ask(suggestion)} className="whitespace-nowrap text-body-sm">{suggestion}</Button>
              </li>
            ))}
          </ul>
          </motion.div>

          <motion.form layout={reduced ? false : "position"} layoutId={reduced ? undefined : "ask-field"} onSubmit={submit} className="ask-dock flex min-w-0 items-center gap-xs">
            <input id={inputId} data-testid="ask-input" autoFocus value={text} onChange={(event) => setText(event.target.value)} maxLength={200}
              placeholder={mode === "collector" ? "Ask about your cellar" : "Ask about a wine or a pour"} enterKeyHint="send" autoComplete="off"
              className="field-well min-h-12 min-w-0 flex-1 rounded-pill border px-md text-base text-ink focus-ring" />
            <Button type="submit" data-testid="ask-submit" tone="primary" aria-label="Ask" className="flex size-12 shrink-0 items-center justify-center p-0"><Send size={18} aria-hidden="true" /></Button>
          </motion.form>
        </div>
      )}
    </motion.section>
  );
}
