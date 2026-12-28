import type { Metadata } from "next";
import { ReadClient } from "./read-client";

export const metadata: Metadata = { title: "DocForge — PaceReader" };

export default function ReadPage() {
  return <ReadClient />;
}
