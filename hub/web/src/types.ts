export interface Machine {
  id: string; name: string; os: string;
  cursor_version: string | null; extension_version: string | null;
  open_workspaces: string; status: string; last_seen_at: number | null;
  display_name?: string | null;
  local?: boolean;
  cdp_ready?: boolean | null;
  command_submit_workspaces?: string[];
  command_followup_workspaces?: string[];
  models?: {
    id: string;
    label: string;
    params?: {
      id: string;
      label: string;
      kind: "toggle" | "choice";
      options: { value: string; label: string }[];
      defaultValue: string;
    }[];
    variants?: {
      parameterValues: { id: string; value: string }[];
      label: string;
      isMaxMode: boolean;
      isDefaultNonMax: boolean;
      isDefaultMax: boolean;
    }[];
  }[];
  /** Composer 正在用的模型。扩展还没报时没有。 */
  current_model?: string | null;
  current_model_params?: { id: string; value: string }[];
  chatgpt_workspaces?: { root: string; label: string; ready: boolean }[];
  chatgpt_port?: "absent" | "down" | "ready";
}
export interface RunEvent {
  id: number; run_id: string; seq: number; source: string;
  hook_event_name: string | null; payload: string; ts: number; post_terminal: number;
}
export type { RunRow } from "./boardState";
