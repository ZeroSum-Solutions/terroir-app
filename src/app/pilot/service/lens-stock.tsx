"use client";
import {useMemo,useState} from "react";
import {RefreshCw} from "lucide-react";
import type {StockWorkspace, LocatedBottle} from "@/domains/custody/stock-read";
import {summarizeAvailability} from "@/domains/custody/availability";
import {filterVenueWines,summarizeVenueWines,venueWineTotals,vintageText} from "@/domains/custody/venue-wines";
import {BottleGauge} from "./bottle-gauge";

export function stockQuestion(text:string){
  const value=text.trim().replace(/[?!.]+$/,"");
  const pour=/^(?:log (?:a )?([1-9]\d{0,3}) ?ml pour (?:from|of)|pour ([1-9]\d{0,3}) ?ml (?:from|of)) (?:the )?(?:open )?(.+)$/i.exec(value);
  if(pour)return {query:pour[3],ml:Number(pour[1]??pour[2]),open:true};
  const open=/^(?:what(?:'s| is) open|open bottles)$/i.test(value);
  return {query:open?"":value.replace(/^where (?:is|are) (?:the )?/i,""),ml:null,open};
}

function read(data:StockWorkspace){
  try {
    const wines=summarizeVenueWines(summarizeAvailability(data));
    return {wines,totals:venueWineTotals(wines)};
  } catch { return null; }
}

type Props={data:StockWorkspace;refresh:()=>void; draft?:(row:LocatedBottle,ml:number)=>void;locked?:boolean};
export function LensStock({data,refresh,draft,locked}:Props){
  const [text,setText]=useState("");
  const stock=useMemo(()=>read(data),[data]);
  if(!stock)return <p role="status">Check stock records before using this summary.</p>;
  const {wines,totals}=stock;
  const {query,open,ml}=stockQuestion(text);
  const matches=filterVenueWines(wines,query);
  const ids=new Set(matches.filter(w=>!w.conflicting).map(w=>w.packageId));
  const bottles=data.bottles.filter(row=>row.bottle.status==="open"&&ids.has(row.identity.packageId));
  const searching=text.trim()&&!open;
  return <section className="lens-panel grid gap-sm" aria-label="Wine brief">
    <div className="flex items-center justify-between gap-sm">
      <h2 className="text-subheading">At a glance</h2>
      <button className="focus-ring grid size-11 place-items-center" aria-label="Refresh wine brief" onClick={refresh}><RefreshCw size={18}/></button>
    </div>
    <div className="lens-facts"><span>{totals.wines} wines</span><span>{totals.sealedPackages??"Unknown"} sealed</span><span>{totals.openBottles} open</span></div>
    <label className="lens-ask"><span className="lens-orb" aria-hidden="true"/><input type="search" aria-label="Ask about wine" placeholder="Where is the Pinot Noir?" maxLength={200} value={text} onChange={e=>setText(e.target.value)}/></label>
    <div className="lens-facts"><button onClick={()=>setText("What is open?")}>What is open?</button>
      {wines[0]&&<button onClick={()=>setText("Where is the "+wines[0].identity.wineName+"?")}>Find {wines[0].identity.wineName}</button>}</div>
    {searching?<div aria-live="polite">
      {matches.length===0?"No matching wine. Try a name, vintage or place.":matches.slice(0,10).map(wine=><div className="lens-result" key={wine.packageId}>
        <strong>{wine.identity.producerName} {wine.identity.wineName} · {vintageText(wine.identity)}</strong>
        <p>{wine.conflicting?"Check conflicting stock":(wine.onHand??"Unknown")+" on hand"} · {wine.places.map(place=>place.label).join(" / ")}</p>
      </div>)}
      {matches.length>10&&<p>Showing 10 of {matches.length}. Refine your search.</p>}
    </div>:<div>
      <h3 className="mb-sm font-semibold">Open bottles</h3>
      {!bottles.length&&<p>{totals.openBottles===0?"No open bottles.":"No verified matches. Check stock details."}</p>}
      <div className="lens-tiles">{bottles.slice(0,8).map(row=>{
        const {identity,bottle,locationLabel}=row;
        const amount=ml??Math.min(150,bottle.remainingMl);
        return <article key={bottle.bottleId}>
          <BottleGauge remainingMl={bottle.remainingMl} capacityMl={bottle.capturedCapacityMl}/>
          <strong>{identity.wineName} · {vintageText(identity)}</strong>
          <p>{identity.producerName} · {locationLabel} · …{bottle.bottleId.slice(-6)}</p>
          <p>{bottle.remainingMl} ml left</p>
          {amount>bottle.remainingMl?<p>Insufficient volume</p>:draft&&amount>0&&<button className="lens-action focus-ring" disabled={locked} onClick={()=>draft(row,amount)}>Review {amount} ml pour</button>}
        </article>;
      })}</div>
      {bottles.length>8&&<p>Showing 8 of {bottles.length} open bottles.</p>}
      {ml&&!draft&&<p>Open Service to review a pour. No stock changed.</p>}
    </div>}
  </section>;
}
