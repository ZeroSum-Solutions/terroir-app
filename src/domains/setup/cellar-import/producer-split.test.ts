import { expect, it } from "vitest";
import { foldName, splitProducers } from "./producer-split";

const split = (texts: string[], known?: string[]) => splitProducers(texts, known).map(({ producer, wine, sure }) => [producer, wine, sure]);

it("learns a producer from the wines that follow the same name", () => {
  expect(split(["Exemplier Zorba", "Exemplier Kalimba"])).toEqual([["Exemplier", "Zorba", true], ["Exemplier", "Kalimba", true]]);
});
it("ends a producer where a place begins", () => {
  expect(split(["Domaine Exemplier Gevrey-Chambertin Vieilles Vignes"])).toEqual([["Domaine Exemplier", "Gevrey-Chambertin Vieilles Vignes", true]]);
});
it("keeps a person's name whole", () => {
  expect(split(["Domaine Jean Exemplier Chablis", "Exemplier & Modelier Pommard"])).toEqual([["Domaine Jean Exemplier", "Chablis", true], ["Exemplier & Modelier", "Pommard", true]]);
});
it("uses the producers a list names itself", () => {
  expect(split(["Exemplier Zorba Kalimba"], ["Exemplier Zorba"])).toEqual([["Exemplier Zorba", "Kalimba", true]]);
});
it("says when it guesses", () => {
  expect(split(["Exemplier"])).toEqual([["Exemplier", "Exemplier", false]]);
  expect(split(["Exemplier Zorba Kalimba"])[0][2]).toBe(false);
});
it("writes one producer one way, and loses no word", () => {
  const texts = ["Domaine Modèlier Chablis", "Domaine Modelier Pommard", "Domaine Modèlier Volnay"];
  const result = splitProducers(texts);
  expect(new Set(result.map((item) => item.producer))).toEqual(new Set(["Domaine Modèlier"]));
  expect(result.map((item) => foldName(`${item.producer} ${item.wine}`))).toEqual(texts.map(foldName));
});
