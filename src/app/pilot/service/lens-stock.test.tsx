import {it,expect,vi} from "vitest";
import {act} from "react";
import {createRoot} from "react-dom/client";
import {initialState} from "@/lens/core/store";
import {LensStock,stockQuestion} from "./lens-stock";

it("only recognizes an explicit pour and never sends it from Ask",()=>{
  expect(stockQuestion("Don't log a 150 ml pour from Pinot").ml).toBeNull();
  expect(stockQuestion("Where is the Pinot?").query).toBe("Pinot");
  const draft=vi.fn();
  const data=initialState().venue;
  const row=data.bottles.find(b=>b.bottle.status==="open"&&b.bottle.remainingMl>=70)!;
  const host=document.createElement("div");
  const root=createRoot(host);
  try {
    act(()=>root.render(<LensStock data={data} refresh={vi.fn()} draft={draft}/>));
    const input=host.querySelector("input")!;
    act(()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"Log a 70 ml pour from the open "+row.identity.wineName);
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    expect(draft).not.toHaveBeenCalled();
    act(()=>Array.from(host.querySelectorAll("button")).find(b=>b.textContent==="Review 70 ml pour")!.click());
    expect(draft).toHaveBeenCalledWith(row,70);
  } finally {act(()=>root.unmount());}
});
