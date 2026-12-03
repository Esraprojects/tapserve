import { DEMO_EMAIL } from "@tapserve/db";

/** The public demo site sets DEMO_MODE=on. Real deployments leave it unset, so the demo login is off. */
export function demoEnabled(): boolean {
  return process.env.DEMO_MODE === "on";
}

export function isDemoUser(email: string | null | undefined): boolean {
  return demoEnabled() && email === DEMO_EMAIL;
}
