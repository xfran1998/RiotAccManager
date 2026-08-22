export type Product = "league_of_legends" | "valorant" | null;

export interface Profile {
  id: string;
  name: string;
  product: Product;
  logged_in: boolean;
  server_id: string | null;
  has_credentials: boolean;
}

export interface Server {
  id: string;
  name: string;
}

export interface Settings {
  riot_client_dir: string | null;
  active_profile: string | null;
  servers: Server[];
}

export interface SwitchProgress {
  stage: "closing" | "saving" | "restoring" | "launching" | "done";
  percent: number;
}

export const PRODUCT_LABELS: Record<string, string> = {
  league_of_legends: "League of Legends",
  valorant: "VALORANT",
};
