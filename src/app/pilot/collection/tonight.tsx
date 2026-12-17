"use client";
import {useState} from "react";
import type {CollectionWorkspace} from "@/domains/pilot/collection/contract";
import {resolveCollectionPlaces} from "./inventory-export";

const meals = {
  "Roast chicken": /\b(pinot noir|chardonnay|chenin blanc)\b/i,
  Fish: /\b(riesling|sauvignon blanc|albariño|chablis)\b/i,
  Pasta: /\b(sangiovese|chianti|barbera|grenache)\b/i,
  Steak: /\b(cabernet|syrah|shiraz|malbec|merlot)\b/i,
  Celebration: /\b(champagne|brut|cava|sparkling|prosecco)\b/i,
};
type Meal=keyof typeof meals;

export function tonightPicks(data:CollectionWorkspace,meal:Meal){
  const place=resolveCollectionPlaces(data);
  return data.bottles.filter(b=>b.status!=="closed"&&b.remainingMl>0&&place(b.locationId).available
    &&meals[meal].test(b.identity.wine_name)).slice(0,3).map(b=>({b,location:place(b.locationId).label}));
}
export function Tonight({data,choose,locked}:{data:CollectionWorkspace;choose:(id:string)=>void;locked:boolean}){
  const [meal,setMeal]=useState<Meal>("Roast chicken");
  const picks=tonightPicks(data,meal);
  return <section className="lens-panel grid gap-sm" aria-label="Tonight">
    <h2 className="text-subheading">Tonight</h2>
    <p>Choose a meal to match up to three bottles by wine name. Drinking windows are unavailable.</p>
    <div className="lens-facts">{(Object.keys(meals) as Meal[]).map(name=>
      <button key={name} aria-pressed={meal===name} onClick={()=>setMeal(name)}>{name}</button>)}</div>
    <div aria-live="polite">{!picks.length?"No matching bottle with a confirmed place.":picks.map(({b,location})=>
      <button key={b.id} className="lens-result block w-full text-left" disabled={locked} onClick={()=>choose(b.id)}>
        <strong>{b.identity.producer_name} {b.identity.wine_name} {b.identity.vintage_year}</strong>
        <span className="block">{location} · {b.remainingMl} ml · …{b.id.slice(-6)} →</span>
      </button>)}</div>
  </section>;
}
