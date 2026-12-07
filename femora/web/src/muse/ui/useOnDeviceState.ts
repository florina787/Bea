import { useEffect, useState } from "react";
import { getState, subscribe, type EngineState } from "../providers/onDevice/engine";
export function useOnDeviceState(): EngineState {
  const [s, setS] = useState(getState());
  useEffect(() => subscribe(setS), []);
  return s;
}
