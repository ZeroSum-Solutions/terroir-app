"use client";
import {useCallback,useState} from "react";
import {observeCountActiveForm,type CountActiveFormSnapshot} from "@/domains/custody/count-attempt";
import type {CountForm} from "@/domains/custody/count-form";
import type {CountReviewSnapshot} from "./count-progress";

/** Keep the immutable observations which actually produced the displayed state. */
export function useCountObservations(){
 const [observation,setObservation]=useState<{form:CountForm|null;token:CountActiveFormSnapshot|null}>({form:null,token:null});
 const [reviewToken,setReviewToken]=useState<CountReviewSnapshot|null>(null);
 const setForm=useCallback((form:CountForm|null,raw:string|null)=>{
  const token=form&&raw!==null?observeCountActiveForm(form,raw):null;
  setObservation({form:token?.form??form,token});
 },[]);
 return {form:observation.form,formToken:observation.token,setForm,reviewToken,setReviews:setReviewToken,reviews:reviewToken?.reviewed??{}};
}
