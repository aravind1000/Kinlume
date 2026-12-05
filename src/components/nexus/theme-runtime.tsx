"use client";

import { useLayoutEffect } from "react";
import { synchronizeTheme } from "@/lib/ui/theme";

export function ThemeRuntime() {
  useLayoutEffect(synchronizeTheme, []);
  return null;
}
