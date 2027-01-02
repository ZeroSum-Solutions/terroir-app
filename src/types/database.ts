// Generated types for the public schema. Do not edit by hand.
// Re-run after every migration.
//
// Regeneration: `pnpm db:types` on the stack `pnpm db:bootstrap` builds, and
// `pnpm db:types --check` to compare (the CLI generator in this file is not
// compatible with Supabase CLI 3.5.0 output). Hosted: `pnpm run types:gen`
// (needs SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_ID). The "Rebuild source
// checks" workflow does not run either comparison.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      actors: {
        Row: {
          auth_user_id: string | null
          created_at: string
          disabled_at: string | null
          id: string
        }
        Insert: {
          auth_user_id?: string | null
          created_at?: string
          disabled_at?: string | null
          id?: string
        }
        Update: {
          auth_user_id?: string | null
          created_at?: string
          disabled_at?: string | null
          id?: string
        }
        Relationships: []
      }
      age_confirmations: {
        Row: {
          confirmed_at: string
          country: string
          data_region: string
          id: number
          member_id: string
          rule_version: string
        }
        Insert: {
          confirmed_at?: string
          country: string
          data_region: string
          id?: never
          member_id: string
          rule_version: string
        }
        Update: {
          confirmed_at?: string
          country?: string
          data_region?: string
          id?: never
          member_id?: string
          rule_version?: string
        }
        Relationships: [
          {
            foreignKeyName: "age_confirmations_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      agent_conversation_turns: {
        Row: {
          admitted_at: string
          completed_at: string | null
          conversation_id: string
          created_at: string
          person_text: string
          proposal_id: string | null
          reply_text: string | null
          request_hash: string
          result_kind: string | null
          status: string
          turn: number
        }
        Insert: {
          admitted_at?: string
          completed_at?: string | null
          conversation_id: string
          created_at?: string
          person_text: string
          proposal_id?: string | null
          reply_text?: string | null
          request_hash: string
          result_kind?: string | null
          status?: string
          turn: number
        }
        Update: {
          admitted_at?: string
          completed_at?: string | null
          conversation_id?: string
          created_at?: string
          person_text?: string
          proposal_id?: string | null
          reply_text?: string | null
          request_hash?: string
          result_kind?: string | null
          status?: string
          turn?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_conversation_turns_conversation_id_fkey"
            columns: ["conversation_id"]
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_conversations: {
        Row: {
          actor_id: string
          auth_user_id: string
          business_id: string
          created_at: string
          id: string
          last_turn: number
          start_key: string
          venue_id: string
        }
        Insert: {
          actor_id: string
          auth_user_id: string
          business_id: string
          created_at?: string
          id: string
          last_turn?: number
          start_key: string
          venue_id: string
        }
        Update: {
          actor_id?: string
          auth_user_id?: string
          business_id?: string
          created_at?: string
          id?: string
          last_turn?: number
          start_key?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_conversations_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_conversations_venue_id_business_id_fkey"
            columns: ["venue_id", "business_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      agent_count_baselines: {
        Row: {
          outside: Json
          owner_tenant_id: string
          proposal_id: string
          standing: string[]
        }
        Insert: {
          outside: Json
          owner_tenant_id: string
          proposal_id: string
          standing: string[]
        }
        Update: {
          outside?: Json
          owner_tenant_id?: string
          proposal_id?: string
          standing?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "agent_count_baselines_proposal_id_owner_tenant_id_fkey"
            columns: ["proposal_id", "owner_tenant_id"]
            referencedRelation: "agent_proposals"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      agent_proposal_events: {
        Row: {
          actor_id: string
          auth_user_id: string
          detail: Json
          event_kind: string
          id: string
          occurred_at: string
          owner_tenant_id: string
          proposal_id: string
        }
        Insert: {
          actor_id: string
          auth_user_id: string
          detail?: Json
          event_kind: string
          id?: string
          occurred_at: string
          owner_tenant_id: string
          proposal_id: string
        }
        Update: {
          actor_id?: string
          auth_user_id?: string
          detail?: Json
          event_kind?: string
          id?: string
          occurred_at?: string
          owner_tenant_id?: string
          proposal_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_proposal_events_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_proposal_events_proposal_id_owner_tenant_id_fkey"
            columns: ["proposal_id", "owner_tenant_id"]
            referencedRelation: "agent_proposals"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      agent_proposals: {
        Row: {
          agent_role: string
          basis: Json
          binding: Json
          cost_draft_id: string | null
          cost_draft_revision: number | null
          created_at: string
          created_by_actor_id: string
          created_by_auth_user_id: string
          decided_at: string | null
          decided_by_actor_id: string | null
          digest: string
          failure_code: string | null
          id: string
          kind: string
          operation_key: string
          owner_tenant_id: string
          proposer: string
          result: Json | null
          scope_kind: string
          status: string
          tenant_kind: string
          undo_operation_key: string | null
          undo_result: Json | null
          undo_state: string
          undone_at: string | null
          undone_by_actor_id: string | null
          venue_id: string | null
        }
        Insert: {
          agent_role: string
          basis: Json
          binding: Json
          cost_draft_id?: string | null
          cost_draft_revision?: number | null
          created_at: string
          created_by_actor_id: string
          created_by_auth_user_id: string
          decided_at?: string | null
          decided_by_actor_id?: string | null
          digest: string
          failure_code?: string | null
          id: string
          kind: string
          operation_key: string
          owner_tenant_id: string
          proposer: string
          result?: Json | null
          scope_kind: string
          status?: string
          tenant_kind: string
          undo_operation_key?: string | null
          undo_result?: Json | null
          undo_state?: string
          undone_at?: string | null
          undone_by_actor_id?: string | null
          venue_id?: string | null
        }
        Update: {
          agent_role?: string
          basis?: Json
          binding?: Json
          cost_draft_id?: string | null
          cost_draft_revision?: number | null
          created_at?: string
          created_by_actor_id?: string
          created_by_auth_user_id?: string
          decided_at?: string | null
          decided_by_actor_id?: string | null
          digest?: string
          failure_code?: string | null
          id?: string
          kind?: string
          operation_key?: string
          owner_tenant_id?: string
          proposer?: string
          result?: Json | null
          scope_kind?: string
          status?: string
          tenant_kind?: string
          undo_operation_key?: string | null
          undo_result?: Json | null
          undo_state?: string
          undone_at?: string | null
          undone_by_actor_id?: string | null
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_proposals_created_by_actor_id_fkey"
            columns: ["created_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_proposals_decided_by_actor_id_fkey"
            columns: ["decided_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_proposals_owner_tenant_id_tenant_kind_fkey"
            columns: ["owner_tenant_id", "tenant_kind"]
            referencedRelation: "tenants"
            referencedColumns: ["id", "kind"]
          },
          {
            foreignKeyName: "agent_proposals_undone_by_actor_id_fkey"
            columns: ["undone_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_proposals_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      availability_events: {
        Row: {
          created_at: string
          delta: number | null
          direction: string
          id: string
          note: string | null
          restaurant_id: string
          user_id: string | null
          wine_id: string
        }
        Insert: {
          created_at?: string
          delta?: number | null
          direction: string
          id?: string
          note?: string | null
          restaurant_id: string
          user_id?: string | null
          wine_id: string
        }
        Update: {
          created_at?: string
          delta?: number | null
          direction?: string
          id?: string
          note?: string | null
          restaurant_id?: string
          user_id?: string | null
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "availability_events_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "availability_events_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      background_jobs: {
        Row: {
          attempt_count: number
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          created_by: string | null
          error_code: string | null
          error_message: string | null
          finished_at: string | null
          id: string
          idempotency_key: string | null
          job_type: string
          max_attempts: number
          metadata: Json
          restaurant_id: string
          result: Json
          run_after: string
          started_at: string | null
          status: string
          subject_id: string | null
          subject_table: string | null
          updated_at: string
        }
        Insert: {
          attempt_count?: number
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          created_by?: string | null
          error_code?: string | null
          error_message?: string | null
          finished_at?: string | null
          id?: string
          idempotency_key?: string | null
          job_type: string
          max_attempts?: number
          metadata?: Json
          restaurant_id: string
          result?: Json
          run_after?: string
          started_at?: string | null
          status?: string
          subject_id?: string | null
          subject_table?: string | null
          updated_at?: string
        }
        Update: {
          attempt_count?: number
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          created_by?: string | null
          error_code?: string | null
          error_message?: string | null
          finished_at?: string | null
          id?: string
          idempotency_key?: string | null
          job_type?: string
          max_attempts?: number
          metadata?: Json
          restaurant_id?: string
          result?: Json
          run_after?: string
          started_at?: string | null
          status?: string
          subject_id?: string | null
          subject_table?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "background_jobs_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bins: {
        Row: {
          capacity: number | null
          code: string
          created_at: string
          id: string
          priority: number
          restaurant_id: string
          retired_at: string | null
          sort_order: number
          updated_at: string
          zone: string | null
        }
        Insert: {
          capacity?: number | null
          code: string
          created_at?: string
          id?: string
          priority?: number
          restaurant_id: string
          retired_at?: string | null
          sort_order?: number
          updated_at?: string
          zone?: string | null
        }
        Update: {
          capacity?: number | null
          code?: string
          created_at?: string
          id?: string
          priority?: number
          restaurant_id?: string
          retired_at?: string | null
          sort_order?: number
          updated_at?: string
          zone?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bins_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bottle_claims: {
        Row: {
          actor_id: string
          bottle_id: string
          claim_id: string
          confidence: string | null
          entry_id: string
          kind: string | null
          operation_key: string
          owner_tenant_id: string
          recorded_at: string
          replaces: string | null
          said_when: string | null
          source: string | null
          words: string | null
        }
        Insert: {
          actor_id: string
          bottle_id: string
          claim_id: string
          confidence?: string | null
          entry_id?: string
          kind?: string | null
          operation_key: string
          owner_tenant_id: string
          recorded_at?: string
          replaces?: string | null
          said_when?: string | null
          source?: string | null
          words?: string | null
        }
        Update: {
          actor_id?: string
          bottle_id?: string
          claim_id?: string
          confidence?: string | null
          entry_id?: string
          kind?: string | null
          operation_key?: string
          owner_tenant_id?: string
          recorded_at?: string
          replaces?: string | null
          said_when?: string | null
          source?: string | null
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bottle_claims_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bottle_claims_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "bottle_claims_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "bottle_claims_replaces_claim_id_bottle_id_fkey"
            columns: ["replaces", "claim_id", "bottle_id"]
            referencedRelation: "bottle_claims"
            referencedColumns: ["entry_id", "claim_id", "bottle_id"]
          },
        ]
      }
      bottle_closeouts: {
        Row: {
          actual_remaining_ml: number
          closed_at: string
          closed_by: string | null
          id: string
          open_bottle_id: string | null
          opened_at: string | null
          preservation_method: string
          reason_code_id: string | null
          restaurant_id: string
          theoretical_remaining_ml: number
          variance_ml: number | null
          wine_id: string
          written_off_ml: number
        }
        Insert: {
          actual_remaining_ml: number
          closed_at?: string
          closed_by?: string | null
          id?: string
          open_bottle_id?: string | null
          opened_at?: string | null
          preservation_method: string
          reason_code_id?: string | null
          restaurant_id: string
          theoretical_remaining_ml: number
          variance_ml?: number | null
          wine_id: string
          written_off_ml?: number
        }
        Update: {
          actual_remaining_ml?: number
          closed_at?: string
          closed_by?: string | null
          id?: string
          open_bottle_id?: string | null
          opened_at?: string | null
          preservation_method?: string
          reason_code_id?: string | null
          restaurant_id?: string
          theoretical_remaining_ml?: number
          variance_ml?: number | null
          wine_id?: string
          written_off_ml?: number
        }
        Relationships: [
          {
            foreignKeyName: "bottle_closeouts_open_bottle_id_fkey"
            columns: ["open_bottle_id"]
            referencedRelation: "open_bottles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bottle_closeouts_reason_code_id_fkey"
            columns: ["reason_code_id"]
            referencedRelation: "reason_codes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bottle_closeouts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bottle_closeouts_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      brand_kits: {
        Row: {
          created_at: string
          id: string
          logo_url: string | null
          palette: Json
          proposals: Json | null
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          logo_url?: string | null
          palette?: Json
          proposals?: Json | null
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          logo_url?: string | null
          palette?: Json
          proposals?: Json | null
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "brand_kits_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      businesses: {
        Row: {
          group_id: string
          id: string
          tenant_kind: string
        }
        Insert: {
          group_id: string
          id: string
          tenant_kind?: string
        }
        Update: {
          group_id?: string
          id?: string
          tenant_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "businesses_group_id_fkey"
            columns: ["group_id"]
            referencedRelation: "operating_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "businesses_tenant_fk"
            columns: ["id", "tenant_kind"]
            referencedRelation: "tenants"
            referencedColumns: ["id", "kind"]
          },
        ]
      }
      canonical_wines: {
        Row: {
          colour: string | null
          country: string | null
          created_at: string
          created_by_restaurant_id: string | null
          created_by_user_id: string | null
          cuvee: string
          cuvee_norm: string
          id: string
          identity_status: string
          lwin7: string | null
          producer: string
          producer_norm: string
          region: string | null
          updated_at: string
          xwines_match_score: number | null
          xwines_wine_id: number | null
        }
        Insert: {
          colour?: string | null
          country?: string | null
          created_at?: string
          created_by_restaurant_id?: string | null
          created_by_user_id?: string | null
          cuvee: string
          cuvee_norm?: string
          id?: string
          identity_status?: string
          lwin7?: string | null
          producer: string
          producer_norm?: string
          region?: string | null
          updated_at?: string
          xwines_match_score?: number | null
          xwines_wine_id?: number | null
        }
        Update: {
          colour?: string | null
          country?: string | null
          created_at?: string
          created_by_restaurant_id?: string | null
          created_by_user_id?: string | null
          cuvee?: string
          cuvee_norm?: string
          id?: string
          identity_status?: string
          lwin7?: string | null
          producer?: string
          producer_norm?: string
          region?: string | null
          updated_at?: string
          xwines_match_score?: number | null
          xwines_wine_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "canonical_wines_created_by_restaurant_id_fkey"
            columns: ["created_by_restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "canonical_wines_xwines_wine_id_fkey"
            columns: ["xwines_wine_id"]
            referencedRelation: "xwines_catalog"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      cellar_config: {
        Row: {
          columns: number
          created_at: string
          health_appreciation_threshold: number
          health_cash_trap_floor: number
          health_dead_stock_days: number
          id: string
          labels: Json
          low_stock_threshold: number
          name: string
          reconcile_variance_threshold_oz: number
          restaurant_id: string
          rows: number
          updated_at: string
        }
        Insert: {
          columns?: number
          created_at?: string
          health_appreciation_threshold?: number
          health_cash_trap_floor?: number
          health_dead_stock_days?: number
          id?: string
          labels?: Json
          low_stock_threshold?: number
          name?: string
          reconcile_variance_threshold_oz?: number
          restaurant_id: string
          rows?: number
          updated_at?: string
        }
        Update: {
          columns?: number
          created_at?: string
          health_appreciation_threshold?: number
          health_cash_trap_floor?: number
          health_dead_stock_days?: number
          id?: string
          labels?: Json
          low_stock_threshold?: number
          name?: string
          reconcile_variance_threshold_oz?: number
          restaurant_id?: string
          rows?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cellar_config_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      cellar_health: {
        Row: {
          computed_at: string
          id: string
          reason: string
          restaurant_id: string
          segment: string
          wine_id: string
        }
        Insert: {
          computed_at?: string
          id?: string
          reason: string
          restaurant_id: string
          segment: string
          wine_id: string
        }
        Update: {
          computed_at?: string
          id?: string
          reason?: string
          restaurant_id?: string
          segment?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cellar_health_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cellar_health_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      closed_apart: {
        Row: {
          actor_id: string
          blocked_since: string | null
          member_id: string
          muted: boolean
        }
        Insert: {
          actor_id: string
          blocked_since?: string | null
          member_id: string
          muted: boolean
        }
        Update: {
          actor_id?: string
          blocked_since?: string | null
          member_id?: string
          muted?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "closed_apart_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      club_endings: {
        Row: {
          actor_id: string
          came_back: boolean
          club_id: string
          ended_at: string
          ended_by: string
          ending_id: number
          member_id: string
          place: string
          since: string
        }
        Insert: {
          actor_id: string
          came_back?: boolean
          club_id: string
          ended_at?: string
          ended_by: string
          ending_id?: never
          member_id: string
          place: string
          since: string
        }
        Update: {
          actor_id?: string
          came_back?: boolean
          club_id?: string
          ended_at?: string
          ended_by?: string
          ending_id?: never
          member_id?: string
          place?: string
          since?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_endings_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "club_endings_club_id_fkey"
            columns: ["club_id"]
            referencedRelation: "clubs"
            referencedColumns: ["club_id"]
          },
          {
            foreignKeyName: "club_endings_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      club_events: {
        Row: {
          about: string | null
          address: string | null
          area: string | null
          audience: string
          blind: boolean
          cancelled_at: string | null
          changed_by: string
          club_id: string
          ends_at: string
          event_id: string
          minutes: number
          planned_at: string
          seats: number | null
          starts_at: string
          starts_local: string
          time_zone: string
          title: string
          version: number
        }
        Insert: {
          about?: string | null
          address?: string | null
          area?: string | null
          audience: string
          blind: boolean
          cancelled_at?: string | null
          changed_by: string
          club_id: string
          ends_at: string
          event_id?: string
          minutes: number
          planned_at?: string
          seats?: number | null
          starts_at: string
          starts_local: string
          time_zone: string
          title: string
          version?: number
        }
        Update: {
          about?: string | null
          address?: string | null
          area?: string | null
          audience?: string
          blind?: boolean
          cancelled_at?: string | null
          changed_by?: string
          club_id?: string
          ends_at?: string
          event_id?: string
          minutes?: number
          planned_at?: string
          seats?: number | null
          starts_at?: string
          starts_local?: string
          time_zone?: string
          title?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "club_events_changed_by_fkey"
            columns: ["changed_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "club_events_club_id_fkey"
            columns: ["club_id"]
            referencedRelation: "clubs"
            referencedColumns: ["club_id"]
          },
        ]
      }
      club_members: {
        Row: {
          actor_id: string
          club_id: string
          member_id: string
          offered: boolean
          organiser_since: string | null
          place: string
          said_no_at: string | null
          since: string
        }
        Insert: {
          actor_id: string
          club_id: string
          member_id: string
          offered?: boolean
          organiser_since?: string | null
          place: string
          said_no_at?: string | null
          since: string
        }
        Update: {
          actor_id?: string
          club_id?: string
          member_id?: string
          offered?: boolean
          organiser_since?: string | null
          place?: string
          said_no_at?: string | null
          since?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_members_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "club_members_club_id_fkey"
            columns: ["club_id"]
            referencedRelation: "clubs"
            referencedColumns: ["club_id"]
          },
          {
            foreignKeyName: "club_members_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      club_removals: {
        Row: {
          actor_id: string
          club_id: string
          late: boolean
          member_id: string
          since: string
        }
        Insert: {
          actor_id: string
          club_id: string
          late: boolean
          member_id: string
          since: string
        }
        Update: {
          actor_id?: string
          club_id?: string
          late?: boolean
          member_id?: string
          since?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_removals_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "club_removals_club_id_fkey"
            columns: ["club_id"]
            referencedRelation: "clubs"
            referencedColumns: ["club_id"]
          },
          {
            foreignKeyName: "club_removals_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      club_rooms: {
        Row: {
          chat_id: string
          club_id: string
        }
        Insert: {
          chat_id: string
          club_id: string
        }
        Update: {
          chat_id?: string
          club_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "club_rooms_chat_id_fkey"
            columns: ["chat_id"]
            referencedRelation: "conversations"
            referencedColumns: ["chat_id"]
          },
          {
            foreignKeyName: "club_rooms_club_id_fkey"
            columns: ["club_id"]
            referencedRelation: "clubs"
            referencedColumns: ["club_id"]
          },
        ]
      }
      clubs: {
        Row: {
          about: string | null
          access: string
          area: string | null
          changed_by: string
          closed_at: string | null
          club_id: string
          name: string
          private_since: string | null
          search_words: string
          started_at: string
          version: number
        }
        Insert: {
          about?: string | null
          access: string
          area?: string | null
          changed_by: string
          closed_at?: string | null
          club_id?: string
          name: string
          private_since?: string | null
          search_words?: string
          started_at?: string
          version?: number
        }
        Update: {
          about?: string | null
          access?: string
          area?: string | null
          changed_by?: string
          closed_at?: string | null
          club_id?: string
          name?: string
          private_since?: string | null
          search_words?: string
          started_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "clubs_changed_by_fkey"
            columns: ["changed_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      collection_consents: {
        Row: {
          actor_ref: string
          consent_version: string
          data_region: string
          granted_at: string
          id: string
          operation_id: string
          owner_tenant_id: string
        }
        Insert: {
          actor_ref: string
          consent_version: string
          data_region: string
          granted_at: string
          id?: string
          operation_id: string
          owner_tenant_id: string
        }
        Update: {
          actor_ref?: string
          consent_version?: string
          data_region?: string
          granted_at?: string
          id?: string
          operation_id?: string
          owner_tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_consents_actor_ref_fkey"
            columns: ["actor_ref"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_consents_operation_id_fkey"
            columns: ["operation_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_consents_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "personal_contexts"
            referencedColumns: ["id"]
          },
        ]
      }
      collection_identity_assertions: {
        Row: {
          asserted_at: string
          identity_snapshot: Json
          operation_id: string
          owner_tenant_id: string
          package_id: string
          rights: string
          source_ref: string
        }
        Insert: {
          asserted_at: string
          identity_snapshot: Json
          operation_id: string
          owner_tenant_id: string
          package_id: string
          rights: string
          source_ref: string
        }
        Update: {
          asserted_at?: string
          identity_snapshot?: Json
          operation_id?: string
          owner_tenant_id?: string
          package_id?: string
          rights?: string
          source_ref?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_identity_assertions_operation_id_fkey"
            columns: ["operation_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_identity_assertions_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "personal_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_identity_assertions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_identity_assertions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
        ]
      }
      collection_photos: {
        Row: {
          bottle_id: string
          byte_size: number
          captured_at: string
          id: string
          mime_type: string
          object_path: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          rights: string
          semantics: string
          sha256: string
        }
        Insert: {
          bottle_id: string
          byte_size: number
          captured_at: string
          id: string
          mime_type: string
          object_path: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          rights: string
          semantics: string
          sha256: string
        }
        Update: {
          bottle_id?: string
          byte_size?: number
          captured_at?: string
          id?: string
          mime_type?: string
          object_path?: string
          operation_id?: string
          owner_tenant_id?: string
          recorded_at?: string
          rights?: string
          semantics?: string
          sha256?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_photos_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "collection_photos_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "collection_photos_operation_id_fkey"
            columns: ["operation_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id"]
          },
        ]
      }
      collection_year_corrections: {
        Row: {
          actor_ref: string
          after_kind: string
          after_year: number | null
          before_kind: string
          before_year: number | null
          corrected_at: string
          id: string
          operation_id: string
          owner_tenant_id: string
          package_id: string
        }
        Insert: {
          actor_ref: string
          after_kind: string
          after_year?: number | null
          before_kind: string
          before_year?: number | null
          corrected_at: string
          id?: string
          operation_id: string
          owner_tenant_id: string
          package_id: string
        }
        Update: {
          actor_ref?: string
          after_kind?: string
          after_year?: number | null
          before_kind?: string
          before_year?: number | null
          corrected_at?: string
          id?: string
          operation_id?: string
          owner_tenant_id?: string
          package_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_year_corrections_actor_ref_fkey"
            columns: ["actor_ref"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_year_corrections_operation_id_fkey"
            columns: ["operation_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_year_corrections_owner_tenant_id_package_id_fkey"
            columns: ["owner_tenant_id", "package_id"]
            referencedRelation: "collection_identity_assertions"
            referencedColumns: ["owner_tenant_id", "package_id"]
          },
          {
            foreignKeyName: "collection_year_corrections_owner_tenant_id_package_id_fkey"
            columns: ["owner_tenant_id", "package_id"]
            referencedRelation: "collection_wines"
            referencedColumns: ["owner_tenant_id", "package_id"]
          },
        ]
      }
      comments: {
        Row: {
          author_member_id: string
          comment_id: string
          deleted_at: string | null
          post_id: string
          reply_to: string | null
          text: string | null
          written_at: string
        }
        Insert: {
          author_member_id: string
          comment_id?: string
          deleted_at?: string | null
          post_id: string
          reply_to?: string | null
          text?: string | null
          written_at?: string
        }
        Update: {
          author_member_id?: string
          comment_id?: string
          deleted_at?: string | null
          post_id?: string
          reply_to?: string | null
          text?: string | null
          written_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "comments_author_member_id_fkey"
            columns: ["author_member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "comments_post_id_fkey"
            columns: ["post_id"]
            referencedRelation: "posts"
            referencedColumns: ["post_id"]
          },
          {
            foreignKeyName: "comments_post_id_reply_to_fkey"
            columns: ["post_id", "reply_to"]
            referencedRelation: "comments"
            referencedColumns: ["post_id", "comment_id"]
          },
        ]
      }
      content_reports: {
        Row: {
          author_actor_id: string | null
          author_member_id: string | null
          created_at: string
          digest: string
          item_id: string
          item_text: string
          kind: string
          note: string | null
          number: number
          photo_ids: string[]
          photos: Json
          reason: string
          report_id: string
          reporter_actor_id: string
          shared: boolean
        }
        Insert: {
          author_actor_id?: string | null
          author_member_id?: string | null
          created_at?: string
          digest: string
          item_id: string
          item_text: string
          kind: string
          note?: string | null
          number: number
          photo_ids: string[]
          photos: Json
          reason: string
          report_id?: string
          reporter_actor_id: string
          shared: boolean
        }
        Update: {
          author_actor_id?: string | null
          author_member_id?: string | null
          created_at?: string
          digest?: string
          item_id?: string
          item_text?: string
          kind?: string
          note?: string | null
          number?: number
          photo_ids?: string[]
          photos?: Json
          reason?: string
          report_id?: string
          reporter_actor_id?: string
          shared?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "content_reports_author_actor_id_fkey"
            columns: ["author_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "content_reports_author_member_id_fkey"
            columns: ["author_member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "content_reports_reporter_actor_id_fkey"
            columns: ["reporter_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
        ]
      }
      conversation_members: {
        Row: {
          chat_id: string
          joined: boolean
          left_at: string | null
          member_id: string
          other_id: string
          seen_at: string | null
        }
        Insert: {
          chat_id: string
          joined: boolean
          left_at?: string | null
          member_id: string
          other_id: string
          seen_at?: string | null
        }
        Update: {
          chat_id?: string
          joined?: boolean
          left_at?: string | null
          member_id?: string
          other_id?: string
          seen_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "conversation_members_chat_id_fkey"
            columns: ["chat_id"]
            referencedRelation: "conversations"
            referencedColumns: ["chat_id"]
          },
          {
            foreignKeyName: "conversation_members_chat_id_other_id_fkey"
            columns: ["chat_id", "other_id"]
            referencedRelation: "conversation_members"
            referencedColumns: ["chat_id", "member_id"]
          },
          {
            foreignKeyName: "conversation_members_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      conversations: {
        Row: {
          at: string
          chat_id: string
          kind: string
          opened: number
        }
        Insert: {
          at: string
          chat_id?: string
          kind?: string
          opened?: never
        }
        Update: {
          at?: string
          chat_id?: string
          kind?: string
          opened?: never
        }
        Relationships: []
      }
      custody_locations: {
        Row: {
          active: boolean
          created_at: string
          id: string
          kind: string
          name: string
          parent_location_id: string | null
          tenant_id: string
          venue_id: string | null
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          kind: string
          name: string
          parent_location_id?: string | null
          tenant_id: string
          venue_id?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          kind?: string
          name?: string
          parent_location_id?: string | null
          tenant_id?: string
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "custody_locations_parent_location_id_tenant_id_fkey"
            columns: ["parent_location_id", "tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "custody_locations_tenant_id_fkey"
            columns: ["tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "custody_locations_venue_id_tenant_id_fkey"
            columns: ["venue_id", "tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      descriptors: {
        Row: {
          family: string
          label: string
          slug: string
          sort: number
        }
        Insert: {
          family: string
          label: string
          slug: string
          sort?: number
        }
        Update: {
          family?: string
          label?: string
          slug?: string
          sort?: number
        }
        Relationships: []
      }
      event_notes: {
        Row: {
          actor_id: string
          deleted_at: string | null
          event_id: string
          half_stars: number | null
          member_id: string
          note_id: string
          pour_id: string | null
          words: string | null
          written_at: string
        }
        Insert: {
          actor_id: string
          deleted_at?: string | null
          event_id: string
          half_stars?: number | null
          member_id: string
          note_id?: string
          pour_id?: string | null
          words?: string | null
          written_at?: string
        }
        Update: {
          actor_id?: string
          deleted_at?: string | null
          event_id?: string
          half_stars?: number | null
          member_id?: string
          note_id?: string
          pour_id?: string | null
          words?: string | null
          written_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "event_notes_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "event_notes_event_id_fkey"
            columns: ["event_id"]
            referencedRelation: "club_events"
            referencedColumns: ["event_id"]
          },
          {
            foreignKeyName: "event_notes_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "event_notes_pour_id_fkey"
            columns: ["pour_id"]
            referencedRelation: "event_wines"
            referencedColumns: ["pour_id"]
          },
        ]
      }
      event_rsvps: {
        Row: {
          actor_id: string
          event_id: string
          member_id: string
          seat: string
          since: string
          went: boolean
        }
        Insert: {
          actor_id: string
          event_id: string
          member_id: string
          seat: string
          since: string
          went?: boolean
        }
        Update: {
          actor_id?: string
          event_id?: string
          member_id?: string
          seat?: string
          since?: string
          went?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "event_rsvps_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "event_rsvps_event_id_fkey"
            columns: ["event_id"]
            referencedRelation: "club_events"
            referencedColumns: ["event_id"]
          },
          {
            foreignKeyName: "event_rsvps_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      event_wines: {
        Row: {
          edition_id: string | null
          event_id: string
          position: number
          pour_id: string
          shown_at: string | null
          wine_id: string
        }
        Insert: {
          edition_id?: string | null
          event_id: string
          position: number
          pour_id?: string
          shown_at?: string | null
          wine_id: string
        }
        Update: {
          edition_id?: string | null
          event_id?: string
          position?: number
          pour_id?: string
          shown_at?: string | null
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "event_wines_edition_id_fkey"
            columns: ["edition_id"]
            referencedRelation: "wine_page_editions"
            referencedColumns: ["edition_id"]
          },
          {
            foreignKeyName: "event_wines_event_id_fkey"
            columns: ["event_id"]
            referencedRelation: "club_events"
            referencedColumns: ["event_id"]
          },
          {
            foreignKeyName: "event_wines_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      identity_merge_log: {
        Row: {
          id: string
          merge_type: string
          merged_at: string
          merged_by: string | null
          moved_counts: Json
          restaurant_id: string | null
          source_id: string
          source_snapshot: Json
          target_id: string
        }
        Insert: {
          id?: string
          merge_type: string
          merged_at?: string
          merged_by?: string | null
          moved_counts: Json
          restaurant_id?: string | null
          source_id: string
          source_snapshot: Json
          target_id: string
        }
        Update: {
          id?: string
          merge_type?: string
          merged_at?: string
          merged_by?: string | null
          moved_counts?: Json
          restaurant_id?: string | null
          source_id?: string
          source_snapshot?: Json
          target_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "identity_merge_log_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      import_batch_rows: {
        Row: {
          applied_inventory_item_id: string | null
          applied_wine_id: string | null
          apply_attempts: number
          apply_status: string
          batch_id: string
          cost_status: string
          created_at: string
          duplicate_reason: Json | null
          id: string
          last_error_message: string | null
          lwin_id: string | null
          lwin_score: number | null
          lwin_status: string
          manual_unit_cost: number | null
          raw: Json
          resolution: string
          resolved_at: string | null
          resolved_by: string | null
          restaurant_id: string
          row_number: number
          row_state: string
          updated_at: string
          validation_errors: Json
        }
        Insert: {
          applied_inventory_item_id?: string | null
          applied_wine_id?: string | null
          apply_attempts?: number
          apply_status?: string
          batch_id: string
          cost_status?: string
          created_at?: string
          duplicate_reason?: Json | null
          id?: string
          last_error_message?: string | null
          lwin_id?: string | null
          lwin_score?: number | null
          lwin_status?: string
          manual_unit_cost?: number | null
          raw: Json
          resolution?: string
          resolved_at?: string | null
          resolved_by?: string | null
          restaurant_id: string
          row_number: number
          row_state: string
          updated_at?: string
          validation_errors?: Json
        }
        Update: {
          applied_inventory_item_id?: string | null
          applied_wine_id?: string | null
          apply_attempts?: number
          apply_status?: string
          batch_id?: string
          cost_status?: string
          created_at?: string
          duplicate_reason?: Json | null
          id?: string
          last_error_message?: string | null
          lwin_id?: string | null
          lwin_score?: number | null
          lwin_status?: string
          manual_unit_cost?: number | null
          raw?: Json
          resolution?: string
          resolved_at?: string | null
          resolved_by?: string | null
          restaurant_id?: string
          row_number?: number
          row_state?: string
          updated_at?: string
          validation_errors?: Json
        }
        Relationships: [
          {
            foreignKeyName: "import_batch_rows_applied_inventory_item_id_fkey"
            columns: ["applied_inventory_item_id"]
            referencedRelation: "inventory_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_batch_rows_applied_wine_id_fkey"
            columns: ["applied_wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_batch_rows_batch_restaurant_fkey"
            columns: ["batch_id", "restaurant_id"]
            referencedRelation: "import_batches"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      import_batches: {
        Row: {
          chunk_index: number | null
          chunk_total: number | null
          content_sha256: string | null
          created_at: string
          created_by: string | null
          filename: string
          id: string
          restaurant_id: string
          reverted_at: string | null
          reverted_by: string | null
          session_id: string | null
          status: string
          total_rows: number
          updated_at: string
        }
        Insert: {
          chunk_index?: number | null
          chunk_total?: number | null
          content_sha256?: string | null
          created_at?: string
          created_by?: string | null
          filename: string
          id?: string
          restaurant_id: string
          reverted_at?: string | null
          reverted_by?: string | null
          session_id?: string | null
          status?: string
          total_rows: number
          updated_at?: string
        }
        Update: {
          chunk_index?: number | null
          chunk_total?: number | null
          content_sha256?: string | null
          created_at?: string
          created_by?: string | null
          filename?: string
          id?: string
          restaurant_id?: string
          reverted_at?: string | null
          reverted_by?: string | null
          session_id?: string | null
          status?: string
          total_rows?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_batches_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_batches_session_id_fkey"
            columns: ["session_id"]
            referencedRelation: "import_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      import_sessions: {
        Row: {
          created_at: string
          created_by: string | null
          declared_chunk_total: number | null
          id: string
          label: string | null
          restaurant_id: string
          source_sha256: string | null
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          declared_chunk_total?: number | null
          id?: string
          label?: string | null
          restaurant_id: string
          source_sha256?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          declared_chunk_total?: number | null
          id?: string
          label?: string | null
          restaurant_id?: string
          source_sha256?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_sessions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_items: {
        Row: {
          added_at: string
          added_via: Database["public"]["Enums"]["added_via"]
          bin_id: string | null
          bin_location: string | null
          currency: string | null
          format: string | null
          id: string
          invoice_scan_id: string | null
          quantity: number
          restaurant_id: string
          section: string | null
          unit_cost: number
          updated_at: string
          wine_id: string
        }
        Insert: {
          added_at?: string
          added_via?: Database["public"]["Enums"]["added_via"]
          bin_id?: string | null
          bin_location?: string | null
          currency?: string | null
          format?: string | null
          id?: string
          invoice_scan_id?: string | null
          quantity: number
          restaurant_id: string
          section?: string | null
          unit_cost: number
          updated_at?: string
          wine_id: string
        }
        Update: {
          added_at?: string
          added_via?: Database["public"]["Enums"]["added_via"]
          bin_id?: string | null
          bin_location?: string | null
          currency?: string | null
          format?: string | null
          id?: string
          invoice_scan_id?: string | null
          quantity?: number
          restaurant_id?: string
          section?: string | null
          unit_cost?: number
          updated_at?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_items_bin_id_fkey"
            columns: ["bin_id"]
            referencedRelation: "bins"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_items_invoice_scan_id_fkey"
            columns: ["invoice_scan_id"]
            referencedRelation: "invoice_scans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_items_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          accepted_at: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string
          restaurant_id: string
          role: Database["public"]["Enums"]["membership_role"]
          token: string
        }
        Insert: {
          accepted_at?: string | null
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by: string
          restaurant_id: string
          role?: Database["public"]["Enums"]["membership_role"]
          token?: string
        }
        Update: {
          accepted_at?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string
          restaurant_id?: string
          role?: Database["public"]["Enums"]["membership_role"]
          token?: string
        }
        Relationships: [
          {
            foreignKeyName: "invitations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_scan_deletions: {
        Row: {
          bottles_removed: number
          deleted_at: string
          deleted_by: string | null
          distributor_name: string
          final_line_items: Json
          id: string
          inventory_rows_deleted: number
          invoice_number: string | null
          invoice_scan_id: string
          item_count: number
          restaurant_id: string
          scan_status: string
        }
        Insert: {
          bottles_removed: number
          deleted_at?: string
          deleted_by?: string | null
          distributor_name: string
          final_line_items: Json
          id?: string
          inventory_rows_deleted: number
          invoice_number?: string | null
          invoice_scan_id: string
          item_count: number
          restaurant_id: string
          scan_status: string
        }
        Update: {
          bottles_removed?: number
          deleted_at?: string
          deleted_by?: string | null
          distributor_name?: string
          final_line_items?: Json
          id?: string
          inventory_rows_deleted?: number
          invoice_number?: string | null
          invoice_scan_id?: string
          item_count?: number
          restaurant_id?: string
          scan_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_scan_deletions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_scans: {
        Row: {
          accuracy_score: number | null
          committed_at: string | null
          created_at: string
          created_by: string | null
          distributor_name: string
          edits: Json
          extra_image_paths: Json
          final_line_items: Json
          id: string
          invoice_date: string | null
          invoice_number: string | null
          item_count: number
          ocr_text: Json | null
          parsed_line_items: Json
          raw_image_path: string | null
          restaurant_id: string
          status: string
          status_reason: string | null
          updated_at: string
        }
        Insert: {
          accuracy_score?: number | null
          committed_at?: string | null
          created_at?: string
          created_by?: string | null
          distributor_name: string
          edits?: Json
          extra_image_paths?: Json
          final_line_items: Json
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          item_count?: number
          ocr_text?: Json | null
          parsed_line_items: Json
          raw_image_path?: string | null
          restaurant_id: string
          status?: string
          status_reason?: string | null
          updated_at?: string
        }
        Update: {
          accuracy_score?: number | null
          committed_at?: string | null
          created_at?: string
          created_by?: string | null
          distributor_name?: string
          edits?: Json
          extra_image_paths?: Json
          final_line_items?: Json
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          item_count?: number
          ocr_text?: Json | null
          parsed_line_items?: Json
          raw_image_path?: string | null
          restaurant_id?: string
          status?: string
          status_reason?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_scans_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      lesson_progress: {
        Row: {
          finished_at: string
          lesson_id: string
          member_id: string
          version: number
        }
        Insert: {
          finished_at?: string
          lesson_id: string
          member_id: string
          version: number
        }
        Update: {
          finished_at?: string
          lesson_id?: string
          member_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "lesson_progress_lesson_id_version_fkey"
            columns: ["lesson_id", "version"]
            referencedRelation: "lesson_versions"
            referencedColumns: ["lesson_id", "version"]
          },
          {
            foreignKeyName: "lesson_progress_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      lesson_versions: {
        Row: {
          content: Json | null
          lesson_id: string
          note: string | null
          published_at: string
          published_by: string
          version: number
        }
        Insert: {
          content?: Json | null
          lesson_id: string
          note?: string | null
          published_at?: string
          published_by: string
          version: number
        }
        Update: {
          content?: Json | null
          lesson_id?: string
          note?: string | null
          published_at?: string
          published_by?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "lesson_versions_lesson_id_fkey"
            columns: ["lesson_id"]
            referencedRelation: "lessons"
            referencedColumns: ["lesson_id"]
          },
          {
            foreignKeyName: "lesson_versions_published_by_fkey"
            columns: ["published_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      lessons: {
        Row: {
          author: string
          lesson_id: string
          page_id: string | null
          published_at: string
          removed_at: string | null
          removed_by: string | null
          team_id: string | null
        }
        Insert: {
          author?: string
          lesson_id?: string
          page_id?: string | null
          published_at?: string
          removed_at?: string | null
          removed_by?: string | null
          team_id?: string | null
        }
        Update: {
          author?: string
          lesson_id?: string
          page_id?: string | null
          published_at?: string
          removed_at?: string | null
          removed_by?: string | null
          team_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lessons_page_id_fkey"
            columns: ["page_id"]
            referencedRelation: "producer_pages"
            referencedColumns: ["page_id"]
          },
          {
            foreignKeyName: "lessons_removed_by_fkey"
            columns: ["removed_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "lessons_team_id_fkey"
            columns: ["team_id"]
            referencedRelation: "producer_claims"
            referencedColumns: ["claim_id"]
          },
        ]
      }
      listing_enquiries: {
        Row: {
          asked_at: string
          buyer_id: string
          chat_id: string | null
          deleted_at: string | null
          enquiry_id: string
          listing_id: string
          words: string | null
        }
        Insert: {
          asked_at?: string
          buyer_id: string
          chat_id?: string | null
          deleted_at?: string | null
          enquiry_id?: string
          listing_id: string
          words?: string | null
        }
        Update: {
          asked_at?: string
          buyer_id?: string
          chat_id?: string | null
          deleted_at?: string | null
          enquiry_id?: string
          listing_id?: string
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "listing_enquiries_buyer_id_fkey"
            columns: ["buyer_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "listing_enquiries_chat_id_fkey"
            columns: ["chat_id"]
            referencedRelation: "conversations"
            referencedColumns: ["chat_id"]
          },
          {
            foreignKeyName: "listing_enquiries_listing_id_fkey"
            columns: ["listing_id"]
            referencedRelation: "listings"
            referencedColumns: ["listing_id"]
          },
        ]
      }
      listing_history: {
        Row: {
          confidence: string | null
          entry_id: string
          kind: string
          line: number
          listing_id: string
          said_when: string | null
          source: string
          words: string | null
        }
        Insert: {
          confidence?: string | null
          entry_id: string
          kind: string
          line: number
          listing_id: string
          said_when?: string | null
          source: string
          words?: string | null
        }
        Update: {
          confidence?: string | null
          entry_id?: string
          kind?: string
          line?: number
          listing_id?: string
          said_when?: string | null
          source?: string
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "listing_history_listing_id_fkey"
            columns: ["listing_id"]
            referencedRelation: "listings"
            referencedColumns: ["listing_id"]
          },
        ]
      }
      listing_offers: {
        Row: {
          amount_minor: number
          buyer_terms: string
          currency: string
          enquiry_id: string
          listing_id: string
          made_at: string
          offer_id: string
          seller_terms: string | null
          settled_at: string | null
          state: string
          wine_changed: boolean
        }
        Insert: {
          amount_minor: number
          buyer_terms: string
          currency: string
          enquiry_id: string
          listing_id: string
          made_at?: string
          offer_id?: string
          seller_terms?: string | null
          settled_at?: string | null
          state?: string
          wine_changed?: boolean
        }
        Update: {
          amount_minor?: number
          buyer_terms?: string
          currency?: string
          enquiry_id?: string
          listing_id?: string
          made_at?: string
          offer_id?: string
          seller_terms?: string | null
          settled_at?: string | null
          state?: string
          wine_changed?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "listing_offers_enquiry_id_listing_id_fkey"
            columns: ["enquiry_id", "listing_id"]
            referencedRelation: "listing_enquiries"
            referencedColumns: ["enquiry_id", "listing_id"]
          },
        ]
      }
      listings: {
        Row: {
          amount_minor: number | null
          bottle_gone: boolean
          bottle_id: string
          currency: string | null
          edition_id: string | null
          ended_at: string | null
          expires_at: string
          listed_at: string
          listing_id: string
          note: string | null
          outcome: string | null
          owner_tenant_id: string
          seller_id: string
          size_ml: number
          version: number
          wine_id: string
          wiped_at: string | null
        }
        Insert: {
          amount_minor?: number | null
          bottle_gone?: boolean
          bottle_id: string
          currency?: string | null
          edition_id?: string | null
          ended_at?: string | null
          expires_at: string
          listed_at?: string
          listing_id?: string
          note?: string | null
          outcome?: string | null
          owner_tenant_id: string
          seller_id: string
          size_ml: number
          version?: number
          wine_id: string
          wiped_at?: string | null
        }
        Update: {
          amount_minor?: number | null
          bottle_gone?: boolean
          bottle_id?: string
          currency?: string | null
          edition_id?: string | null
          ended_at?: string | null
          expires_at?: string
          listed_at?: string
          listing_id?: string
          note?: string | null
          outcome?: string | null
          owner_tenant_id?: string
          seller_id?: string
          size_ml?: number
          version?: number
          wine_id?: string
          wiped_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "listings_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "listings_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "listings_edition_id_fkey"
            columns: ["edition_id"]
            referencedRelation: "wine_page_editions"
            referencedColumns: ["edition_id"]
          },
          {
            foreignKeyName: "listings_seller_id_fkey"
            columns: ["seller_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "listings_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      lwin_catalog: {
        Row: {
          colour: string | null
          country: string | null
          display_name: string
          lwin_id: string
          producer: string | null
          region: string | null
          type: string | null
          varietal: string | null
        }
        Insert: {
          colour?: string | null
          country?: string | null
          display_name: string
          lwin_id: string
          producer?: string | null
          region?: string | null
          type?: string | null
          varietal?: string | null
        }
        Update: {
          colour?: string | null
          country?: string | null
          display_name?: string
          lwin_id?: string
          producer?: string | null
          region?: string | null
          type?: string | null
          varietal?: string | null
        }
        Relationships: []
      }
      lwin_xwines_link_tombstones: {
        Row: {
          created_at: string
          lwin_id: string
          reason: string
          xwines_wine_id: number
        }
        Insert: {
          created_at?: string
          lwin_id: string
          reason: string
          xwines_wine_id: number
        }
        Update: {
          created_at?: string
          lwin_id?: string
          reason?: string
          xwines_wine_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "lwin_xwines_link_tombstones_lwin_id_fkey"
            columns: ["lwin_id"]
            referencedRelation: "lwin_catalog"
            referencedColumns: ["lwin_id"]
          },
          {
            foreignKeyName: "lwin_xwines_link_tombstones_xwines_wine_id_fkey"
            columns: ["xwines_wine_id"]
            referencedRelation: "xwines_catalog"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      lwin_xwines_links: {
        Row: {
          lwin_id: string
          method: string | null
          name_score: number | null
          producer_score: number | null
          review_reason: string | null
          run_id: string
          score: number | null
          second_score: number | null
          status: string
          updated_at: string
          xwines_wine_id: number | null
        }
        Insert: {
          lwin_id: string
          method?: string | null
          name_score?: number | null
          producer_score?: number | null
          review_reason?: string | null
          run_id: string
          score?: number | null
          second_score?: number | null
          status: string
          updated_at?: string
          xwines_wine_id?: number | null
        }
        Update: {
          lwin_id?: string
          method?: string | null
          name_score?: number | null
          producer_score?: number | null
          review_reason?: string | null
          run_id?: string
          score?: number | null
          second_score?: number | null
          status?: string
          updated_at?: string
          xwines_wine_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "lwin_xwines_links_lwin_id_fkey"
            columns: ["lwin_id"]
            referencedRelation: "lwin_catalog"
            referencedColumns: ["lwin_id"]
          },
          {
            foreignKeyName: "lwin_xwines_links_run_id_fkey"
            columns: ["run_id"]
            referencedRelation: "xwines_link_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lwin_xwines_links_xwines_wine_id_fkey"
            columns: ["xwines_wine_id"]
            referencedRelation: "xwines_catalog"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      member_blocks: {
        Row: {
          blocked_actor_id: string
          blocker_actor_id: string
          created_at: string
          display_name: string | null
          handle: string | null
          member_id: string
        }
        Insert: {
          blocked_actor_id: string
          blocker_actor_id: string
          created_at?: string
          display_name?: string | null
          handle?: string | null
          member_id: string
        }
        Update: {
          blocked_actor_id?: string
          blocker_actor_id?: string
          created_at?: string
          display_name?: string | null
          handle?: string | null
          member_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "member_blocks_blocked_actor_id_fkey"
            columns: ["blocked_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_blocks_blocker_actor_id_fkey"
            columns: ["blocker_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_blocks_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      member_consents: {
        Row: {
          agreed: boolean
          data_region: string
          id: number
          member_id: string
          purpose: string
          recorded_at: string
          version: string
        }
        Insert: {
          agreed: boolean
          data_region: string
          id?: never
          member_id: string
          purpose: string
          recorded_at?: string
          version: string
        }
        Update: {
          agreed?: boolean
          data_region?: string
          id?: never
          member_id?: string
          purpose?: string
          recorded_at?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "member_consents_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      member_follows: {
        Row: {
          followed_id: string
          follower_id: string
          since: string
          state: string
        }
        Insert: {
          followed_id: string
          follower_id: string
          since?: string
          state: string
        }
        Update: {
          followed_id?: string
          follower_id?: string
          since?: string
          state?: string
        }
        Relationships: [
          {
            foreignKeyName: "member_follows_followed_id_fkey"
            columns: ["followed_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "member_follows_follower_id_fkey"
            columns: ["follower_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      member_media: {
        Row: {
          claimed_at: string | null
          deleted_at: string | null
          height: number | null
          media_id: string
          operation_key: string
          owner_actor_id: string
          rights: string
          rights_version: string
          sha256: string | null
          source_bytes: number
          source_sha256: string
          started_at: string
          stored_at: string | null
          stored_bytes: number | null
          used_at: string | null
          width: number | null
        }
        Insert: {
          claimed_at?: string | null
          deleted_at?: string | null
          height?: number | null
          media_id?: string
          operation_key: string
          owner_actor_id: string
          rights: string
          rights_version: string
          sha256?: string | null
          source_bytes: number
          source_sha256: string
          started_at?: string
          stored_at?: string | null
          stored_bytes?: number | null
          used_at?: string | null
          width?: number | null
        }
        Update: {
          claimed_at?: string | null
          deleted_at?: string | null
          height?: number | null
          media_id?: string
          operation_key?: string
          owner_actor_id?: string
          rights?: string
          rights_version?: string
          sha256?: string | null
          source_bytes?: number
          source_sha256?: string
          started_at?: string
          stored_at?: string | null
          stored_bytes?: number | null
          used_at?: string | null
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "member_media_owner_actor_id_fkey"
            columns: ["owner_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
        ]
      }
      member_media_uses: {
        Row: {
          description: string | null
          item_id: string
          kind: string
          media_id: string
          position: number
        }
        Insert: {
          description?: string | null
          item_id: string
          kind: string
          media_id: string
          position: number
        }
        Update: {
          description?: string | null
          item_id?: string
          kind?: string
          media_id?: string
          position?: number
        }
        Relationships: [
          {
            foreignKeyName: "member_media_uses_media_id_fkey"
            columns: ["media_id"]
            referencedRelation: "member_media"
            referencedColumns: ["media_id"]
          },
        ]
      }
      member_mutes: {
        Row: {
          created_at: string
          display_name: string | null
          handle: string | null
          member_id: string
          muted_actor_id: string
          muter_actor_id: string
        }
        Insert: {
          created_at?: string
          display_name?: string | null
          handle?: string | null
          member_id: string
          muted_actor_id: string
          muter_actor_id: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          handle?: string | null
          member_id?: string
          muted_actor_id?: string
          muter_actor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "member_mutes_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "member_mutes_muted_actor_id_fkey"
            columns: ["muted_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_mutes_muter_actor_id_fkey"
            columns: ["muter_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
        ]
      }
      member_profiles: {
        Row: {
          actor_id: string
          audience: string
          closed_at: string | null
          display_name: string | null
          handle: string
          joined_at: string
          member_id: string
          personal_tenant_id: string
          version: number
        }
        Insert: {
          actor_id: string
          audience?: string
          closed_at?: string | null
          display_name?: string | null
          handle: string
          joined_at?: string
          member_id?: string
          personal_tenant_id: string
          version?: number
        }
        Update: {
          actor_id?: string
          audience?: string
          closed_at?: string | null
          display_name?: string | null
          handle?: string
          joined_at?: string
          member_id?: string
          personal_tenant_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "member_profiles_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_profiles_personal_tenant_id_fkey"
            columns: ["personal_tenant_id"]
            referencedRelation: "personal_contexts"
            referencedColumns: ["id"]
          },
        ]
      }
      memberships: {
        Row: {
          created_at: string
          id: string
          restaurant_id: string
          role: Database["public"]["Enums"]["membership_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          restaurant_id: string
          role?: Database["public"]["Enums"]["membership_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          restaurant_id?: string
          role?: Database["public"]["Enums"]["membership_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "memberships_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          chat_id: string
          deleted_at: string | null
          edition_id: string | null
          message_id: string
          text: string | null
          wine_id: string | null
          writer_id: string
          written_at: string
        }
        Insert: {
          chat_id: string
          deleted_at?: string | null
          edition_id?: string | null
          message_id?: string
          text?: string | null
          wine_id?: string | null
          writer_id: string
          written_at: string
        }
        Update: {
          chat_id?: string
          deleted_at?: string | null
          edition_id?: string | null
          message_id?: string
          text?: string | null
          wine_id?: string | null
          writer_id?: string
          written_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_chat_id_fkey"
            columns: ["chat_id"]
            referencedRelation: "conversations"
            referencedColumns: ["chat_id"]
          },
          {
            foreignKeyName: "messages_edition_id_fkey"
            columns: ["edition_id"]
            referencedRelation: "wine_page_editions"
            referencedColumns: ["edition_id"]
          },
          {
            foreignKeyName: "messages_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
          {
            foreignKeyName: "messages_writer_id_fkey"
            columns: ["writer_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      moderation_actions: {
        Row: {
          action: string
          author_actor_id: string | null
          created_at: string
          decision_id: string
          id: number
          item_id: string
          item_made_at: string | null
          kind: string
          moderator_actor_id: string
          moderator_member_id: string
          note: string
          number: number
          reports_seen: number
          rule: string | null
          until: string | null
        }
        Insert: {
          action: string
          author_actor_id?: string | null
          created_at?: string
          decision_id?: string
          id?: never
          item_id: string
          item_made_at?: string | null
          kind: string
          moderator_actor_id: string
          moderator_member_id: string
          note: string
          number: number
          reports_seen: number
          rule?: string | null
          until?: string | null
        }
        Update: {
          action?: string
          author_actor_id?: string | null
          created_at?: string
          decision_id?: string
          id?: never
          item_id?: string
          item_made_at?: string | null
          kind?: string
          moderator_actor_id?: string
          moderator_member_id?: string
          note?: string
          number?: number
          reports_seen?: number
          rule?: string | null
          until?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "moderation_actions_author_actor_id_fkey"
            columns: ["author_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "moderation_actions_moderator_actor_id_fkey"
            columns: ["moderator_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "moderation_actions_moderator_member_id_fkey"
            columns: ["moderator_member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      moderator_grants: {
        Row: {
          actor_id: string
          granted_at: string
          revoked_at: string | null
        }
        Insert: {
          actor_id: string
          granted_at?: string
          revoked_at?: string | null
        }
        Update: {
          actor_id?: string
          granted_at?: string
          revoked_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "moderator_grants_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
        ]
      }
      notice_marks: {
        Row: {
          member_id: string
          seen_to: string
        }
        Insert: {
          member_id: string
          seen_to: string
        }
        Update: {
          member_id?: string
          seen_to?: string
        }
        Relationships: [
          {
            foreignKeyName: "notice_marks_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      notices: {
        Row: {
          about_id: string | null
          at: string
          by_id: string | null
          kind: string
          notice_id: string
          opens_id: string | null
          taken_back: boolean
          to_id: string
        }
        Insert: {
          about_id?: string | null
          at: string
          by_id?: string | null
          kind: string
          notice_id?: string
          opens_id?: string | null
          taken_back?: boolean
          to_id: string
        }
        Update: {
          about_id?: string | null
          at?: string
          by_id?: string | null
          kind?: string
          notice_id?: string
          opens_id?: string | null
          taken_back?: boolean
          to_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notices_by_id_fkey"
            columns: ["by_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "notices_to_id_fkey"
            columns: ["to_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      open_bottles: {
        Row: {
          closed_at: string | null
          id: string
          opened_at: string
          opened_by: string | null
          preservation_method: string
          remaining_ml: number
          restaurant_id: string
          source_inventory_item_id: string | null
          wine_id: string
        }
        Insert: {
          closed_at?: string | null
          id?: string
          opened_at?: string
          opened_by?: string | null
          preservation_method?: string
          remaining_ml: number
          restaurant_id: string
          source_inventory_item_id?: string | null
          wine_id: string
        }
        Update: {
          closed_at?: string | null
          id?: string
          opened_at?: string
          opened_by?: string | null
          preservation_method?: string
          remaining_ml?: number
          restaurant_id?: string
          source_inventory_item_id?: string | null
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "open_bottles_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_bottles_source_inventory_item_id_fkey"
            columns: ["source_inventory_item_id"]
            referencedRelation: "inventory_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_bottles_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      operating_groups: {
        Row: {
          archived_at: string | null
          created_at: string
          id: string
          name: string
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      page_chats: {
        Row: {
          answered: boolean
          chat_id: string
          left_at: string | null
          member_id: string
          page_id: string
          seen_at: string | null
          team_id: string
          team_seen_at: string | null
        }
        Insert: {
          answered?: boolean
          chat_id: string
          left_at?: string | null
          member_id: string
          page_id: string
          seen_at?: string | null
          team_id: string
          team_seen_at?: string | null
        }
        Update: {
          answered?: boolean
          chat_id?: string
          left_at?: string | null
          member_id?: string
          page_id?: string
          seen_at?: string | null
          team_id?: string
          team_seen_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "page_chats_chat_id_fkey"
            columns: ["chat_id"]
            referencedRelation: "conversations"
            referencedColumns: ["chat_id"]
          },
          {
            foreignKeyName: "page_chats_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "page_chats_page_id_fkey"
            columns: ["page_id"]
            referencedRelation: "producer_pages"
            referencedColumns: ["page_id"]
          },
          {
            foreignKeyName: "page_chats_team_id_fkey"
            columns: ["team_id"]
            referencedRelation: "producer_claims"
            referencedColumns: ["claim_id"]
          },
        ]
      }
      personal_contexts: {
        Row: {
          id: string
          owner_actor_id: string
          tenant_kind: string
        }
        Insert: {
          id: string
          owner_actor_id: string
          tenant_kind?: string
        }
        Update: {
          id?: string
          owner_actor_id?: string
          tenant_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "personal_contexts_owner_actor_id_fkey"
            columns: ["owner_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "personal_contexts_tenant_fk"
            columns: ["id", "tenant_kind"]
            referencedRelation: "tenants"
            referencedColumns: ["id", "kind"]
          },
        ]
      }
      physical_bottles: {
        Row: {
          captured_capacity_ml: number
          created_at: string
          custody_location_id: string
          id: string
          lot_id: string
          lot_ordinal: number
          owner_tenant_id: string
          remaining_ml: number
          retired: boolean
          state_version: number
          status: string
          venue_id: string | null
          wine_id: string
        }
        Insert: {
          captured_capacity_ml: number
          created_at?: string
          custody_location_id: string
          id?: string
          lot_id: string
          lot_ordinal: number
          owner_tenant_id: string
          remaining_ml: number
          retired?: boolean
          state_version?: number
          status: string
          venue_id?: string | null
          wine_id: string
        }
        Update: {
          captured_capacity_ml?: number
          created_at?: string
          custody_location_id?: string
          id?: string
          lot_id?: string
          lot_ordinal?: number
          owner_tenant_id?: string
          remaining_ml?: number
          retired?: boolean
          state_version?: number
          status?: string
          venue_id?: string | null
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "physical_bottles_custody_location_id_owner_tenant_id_fkey"
            columns: ["custody_location_id", "owner_tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "physical_bottles_lot_id_owner_tenant_id_fkey"
            columns: ["lot_id", "owner_tenant_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "physical_bottles_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
          {
            foreignKeyName: "physical_bottles_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["wine_id"]
          },
          {
            foreignKeyName: "physical_bottles_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "pilot_wines"
            referencedColumns: ["id"]
          },
        ]
      }
      physical_stock_events: {
        Row: {
          actor_ref: string
          after_state: Json
          before_state: Json
          bottle_id: string | null
          custody_location_id: string
          entry_ordinal: number
          event_kind: string
          id: string
          lot_id: string
          movement_id: string | null
          occurred_at: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          reverses_event_id: string | null
          venue_id: string | null
        }
        Insert: {
          actor_ref: string
          after_state: Json
          before_state: Json
          bottle_id?: string | null
          custody_location_id: string
          entry_ordinal: number
          event_kind: string
          id: string
          lot_id: string
          movement_id?: string | null
          occurred_at: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          reverses_event_id?: string | null
          venue_id?: string | null
        }
        Update: {
          actor_ref?: string
          after_state?: Json
          before_state?: Json
          bottle_id?: string | null
          custody_location_id?: string
          entry_ordinal?: number
          event_kind?: string
          id?: string
          lot_id?: string
          movement_id?: string | null
          occurred_at?: string
          operation_id?: string
          owner_tenant_id?: string
          recorded_at?: string
          reverses_event_id?: string | null
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "physical_stock_events_actor_ref_fkey"
            columns: ["actor_ref"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "physical_stock_events_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "physical_stock_events_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "physical_stock_events_custody_location_id_owner_tenant_id_fkey"
            columns: ["custody_location_id", "owner_tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "physical_stock_events_lot_id_owner_tenant_id_fkey"
            columns: ["lot_id", "owner_tenant_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "physical_stock_events_movement_id_owner_tenant_id_fkey"
            columns: ["movement_id", "owner_tenant_id"]
            referencedRelation: "stock_movements"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "physical_stock_events_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "physical_stock_events_reverses_event_id_fkey"
            columns: ["reverses_event_id"]
            referencedRelation: "physical_stock_events"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_actor_grants: {
        Row: {
          business_id: string
          can_view_catalog: boolean
          granted_at: string
          granted_by: string
          id: string
          revoked_at: string | null
          revoked_by: string | null
          role: string
          user_id: string
          venue_id: string
          view_cost: boolean
        }
        Insert: {
          business_id: string
          can_view_catalog?: boolean
          granted_at?: string
          granted_by: string
          id?: string
          revoked_at?: string | null
          revoked_by?: string | null
          role: string
          user_id: string
          venue_id: string
          view_cost?: boolean
        }
        Update: {
          business_id?: string
          can_view_catalog?: boolean
          granted_at?: string
          granted_by?: string
          id?: string
          revoked_at?: string | null
          revoked_by?: string | null
          role?: string
          user_id?: string
          venue_id?: string
          view_cost?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "pilot_actor_grants_venue_business_fk"
            columns: ["venue_id", "business_id"]
            referencedRelation: "pilot_venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_approval_costs: {
        Row: {
          approval_id: string
          cost_basis: string
          cost_minor: number
          currency: string
          effective_at: string
          recorded_at: string
          recorded_by: string
        }
        Insert: {
          approval_id: string
          cost_basis?: string
          cost_minor: number
          currency: string
          effective_at?: string
          recorded_at?: string
          recorded_by: string
        }
        Update: {
          approval_id?: string
          cost_basis?: string
          cost_minor?: number
          currency?: string
          effective_at?: string
          recorded_at?: string
          recorded_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_approval_costs_approval_id_fkey"
            columns: ["approval_id"]
            referencedRelation: "pilot_catalog_approvals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_approval_costs_approval_id_fkey"
            columns: ["approval_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["approval_id"]
          },
        ]
      }
      pilot_businesses: {
        Row: {
          created_at: string
          group_id: string
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          group_id: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          group_id?: string
          id?: string
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_businesses_group_id_fkey"
            columns: ["group_id"]
            referencedRelation: "pilot_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_catalog_approvals: {
        Row: {
          approved_at: string
          approved_by: string
          business_id: string
          effective_from: string
          effective_to: string | null
          id: string
          package_id: string
          source_ref: string
          source_system: string
          venue_id: string
          withdrawn_at: string | null
          withdrawn_by: string | null
        }
        Insert: {
          approved_at?: string
          approved_by: string
          business_id: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          package_id: string
          source_ref: string
          source_system: string
          venue_id: string
          withdrawn_at?: string | null
          withdrawn_by?: string | null
        }
        Update: {
          approved_at?: string
          approved_by?: string
          business_id?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          package_id?: string
          source_ref?: string
          source_system?: string
          venue_id?: string
          withdrawn_at?: string | null
          withdrawn_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pilot_catalog_approvals_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_catalog_approvals_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "pilot_catalog_approvals_venue_business_fk"
            columns: ["venue_id", "business_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_count_baselines: {
        Row: {
          outside: Json
          owner_tenant_id: string
          session_id: string
          standing: string[]
        }
        Insert: {
          outside: Json
          owner_tenant_id: string
          session_id: string
          standing: string[]
        }
        Update: {
          outside?: Json
          owner_tenant_id?: string
          session_id?: string
          standing?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "pilot_count_baselines_session_id_owner_tenant_id_fkey"
            columns: ["session_id", "owner_tenant_id"]
            referencedRelation: "pilot_count_sessions"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      pilot_count_bottle_snapshots: {
        Row: {
          bottle_id: string
          owner_tenant_id: string
          session_id: string
          snapshot: Json
        }
        Insert: {
          bottle_id: string
          owner_tenant_id: string
          session_id: string
          snapshot: Json
        }
        Update: {
          bottle_id?: string
          owner_tenant_id?: string
          session_id?: string
          snapshot?: Json
        }
        Relationships: [
          {
            foreignKeyName: "pilot_count_bottle_snapshots_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_count_bottle_snapshots_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_count_bottle_snapshots_session_id_owner_tenant_id_fkey"
            columns: ["session_id", "owner_tenant_id"]
            referencedRelation: "pilot_count_sessions"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      pilot_count_exact_selectors: {
        Row: {
          auth_user_id: string
          bottle_snapshots: Json
          captured_actor_id: string
          captured_at: string
          display: Json
          lot_account_bindings: Json
          lot_snapshots: Json
          operation_id: string
          owner_tenant_id: string
          selector: Json
          session_id: string
          venue_id: string | null
        }
        Insert: {
          auth_user_id: string
          bottle_snapshots?: Json
          captured_actor_id: string
          captured_at?: string
          display?: Json
          lot_account_bindings?: Json
          lot_snapshots?: Json
          operation_id: string
          owner_tenant_id: string
          selector: Json
          session_id: string
          venue_id?: string | null
        }
        Update: {
          auth_user_id?: string
          bottle_snapshots?: Json
          captured_actor_id?: string
          captured_at?: string
          display?: Json
          lot_account_bindings?: Json
          lot_snapshots?: Json
          operation_id?: string
          owner_tenant_id?: string
          selector?: Json
          session_id?: string
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pilot_count_exact_selectors_captured_actor_id_fkey"
            columns: ["captured_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_count_exact_selectors_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_count_exact_selectors_session_id_owner_tenant_id_fkey"
            columns: ["session_id", "owner_tenant_id"]
            referencedRelation: "pilot_count_sessions"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      pilot_count_lot_snapshots: {
        Row: {
          account_id: string
          custody_location_id: string
          lot_id: string
          owner_tenant_id: string
          session_id: string
          snapshot: Json
          unit_kind: string
        }
        Insert: {
          account_id: string
          custody_location_id: string
          lot_id: string
          owner_tenant_id: string
          session_id: string
          snapshot: Json
          unit_kind?: string
        }
        Update: {
          account_id?: string
          custody_location_id?: string
          lot_id?: string
          owner_tenant_id?: string
          session_id?: string
          snapshot?: Json
          unit_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_count_lot_snapshots_account_id_owner_tenant_id_unit__fkey"
            columns: ["account_id", "owner_tenant_id", "unit_kind"]
            referencedRelation: "stock_accounts"
            referencedColumns: ["id", "owner_tenant_id", "unit_kind"]
          },
          {
            foreignKeyName: "pilot_count_lot_snapshots_custody_location_id_owner_tenant_fkey"
            columns: ["custody_location_id", "owner_tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "pilot_count_lot_snapshots_lot_id_owner_tenant_id_fkey"
            columns: ["lot_id", "owner_tenant_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_count_lot_snapshots_session_id_owner_tenant_id_fkey"
            columns: ["session_id", "owner_tenant_id"]
            referencedRelation: "pilot_count_sessions"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      pilot_count_reconciliations: {
        Row: {
          observed_at: string
          operation_id: string
          session_id: string
        }
        Insert: {
          observed_at: string
          operation_id: string
          session_id: string
        }
        Update: {
          observed_at?: string
          operation_id?: string
          session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_count_reconciliations_operation_id_fkey"
            columns: ["operation_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_count_reconciliations_session_id_fkey"
            columns: ["session_id"]
            referencedRelation: "pilot_count_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_count_sessions: {
        Row: {
          actor_ref: string
          cutoff: string
          id: string
          operation_id: string
          owner_tenant_id: string
          venue_id: string | null
        }
        Insert: {
          actor_ref: string
          cutoff: string
          id: string
          operation_id: string
          owner_tenant_id: string
          venue_id?: string | null
        }
        Update: {
          actor_ref?: string
          cutoff?: string
          id?: string
          operation_id?: string
          owner_tenant_id?: string
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pilot_count_sessions_actor_ref_fkey"
            columns: ["actor_ref"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_count_sessions_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      pilot_groups: {
        Row: {
          created_at: string
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      pilot_packages: {
        Row: {
          canonical_key: string
          created_at: string
          id: string
          package_kind: string
          private_owner_tenant_id: string | null
          release_id: string
          source_id: string
          source_system: string
          volume_ml: number
        }
        Insert: {
          canonical_key: string
          created_at?: string
          id?: string
          package_kind?: string
          private_owner_tenant_id?: string | null
          release_id: string
          source_id: string
          source_system: string
          volume_ml: number
        }
        Update: {
          canonical_key?: string
          created_at?: string
          id?: string
          package_kind?: string
          private_owner_tenant_id?: string | null
          release_id?: string
          source_id?: string
          source_system?: string
          volume_ml?: number
        }
        Relationships: [
          {
            foreignKeyName: "pilot_packages_private_owner_tenant_id_fkey"
            columns: ["private_owner_tenant_id"]
            referencedRelation: "personal_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_packages_release_id_fkey"
            columns: ["release_id"]
            referencedRelation: "pilot_releases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_packages_release_id_fkey"
            columns: ["release_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["release_id"]
          },
        ]
      }
      pilot_pos_import_batches: {
        Row: {
          actor_id: string
          content: string
          content_sha256: string
          file_name: string
          id: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          review_sha256: string
          rights: string
          row_count: number
          schema_version: number
          source_system: string
          venue_id: string
        }
        Insert: {
          actor_id: string
          content: string
          content_sha256: string
          file_name: string
          id: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          review_sha256: string
          rights: string
          row_count: number
          schema_version: number
          source_system: string
          venue_id: string
        }
        Update: {
          actor_id?: string
          content?: string
          content_sha256?: string
          file_name?: string
          id?: string
          operation_id?: string
          owner_tenant_id?: string
          recorded_at?: string
          review_sha256?: string
          rights?: string
          row_count?: number
          schema_version?: number
          source_system?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_import_batches_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_import_batches_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pos_import_batches_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_pos_import_rows: {
        Row: {
          batch_id: string
          disposition: string
          id: string
          observation_id: string | null
          ordinal: number
          owner_tenant_id: string
          package_id: string | null
          quantity_ml: number | null
          reason: string
          source_event_id: string
          source_record: Json
          source_revision: string
          venue_id: string
        }
        Insert: {
          batch_id: string
          disposition: string
          id: string
          observation_id?: string | null
          ordinal: number
          owner_tenant_id: string
          package_id?: string | null
          quantity_ml?: number | null
          reason: string
          source_event_id: string
          source_record: Json
          source_revision: string
          venue_id: string
        }
        Update: {
          batch_id?: string
          disposition?: string
          id?: string
          observation_id?: string | null
          ordinal?: number
          owner_tenant_id?: string
          package_id?: string | null
          quantity_ml?: number | null
          reason?: string
          source_event_id?: string
          source_record?: Json
          source_revision?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_import_rows_batch_id_owner_tenant_id_venue_id_fkey"
            columns: ["batch_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_pos_import_batches"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "pilot_pos_import_rows_observation_id_owner_tenant_id_venue_fkey"
            columns: ["observation_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_pos_observations"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "pilot_pos_import_rows_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_import_rows_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
        ]
      }
      pilot_pos_import_v2_batches: {
        Row: {
          actor_id: string
          content: string
          content_sha256: string
          file_name: string
          id: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          review_sha256: string
          rights: string
          row_count: number
          schema_version: number
          source_system: string
          venue_id: string
        }
        Insert: {
          actor_id: string
          content: string
          content_sha256: string
          file_name: string
          id: string
          operation_id: string
          owner_tenant_id: string
          recorded_at: string
          review_sha256: string
          rights: string
          row_count: number
          schema_version: number
          source_system: string
          venue_id: string
        }
        Update: {
          actor_id?: string
          content?: string
          content_sha256?: string
          file_name?: string
          id?: string
          operation_id?: string
          owner_tenant_id?: string
          recorded_at?: string
          review_sha256?: string
          rights?: string
          row_count?: number
          schema_version?: number
          source_system?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_import_v2_batches_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_import_v2_batches_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pos_import_v2_batches_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_pos_import_v2_rows: {
        Row: {
          batch_id: string
          disposition: string
          id: string
          mapping_series_id: string | null
          mapping_version_id: string | null
          observation_id: string | null
          ordinal: number
          owner_tenant_id: string
          package_id: string | null
          quantity_ml: number | null
          review_record: Json
          source_event_id: string
          source_record: Json
          source_revision: string
          venue_id: string
        }
        Insert: {
          batch_id: string
          disposition: string
          id: string
          mapping_series_id?: string | null
          mapping_version_id?: string | null
          observation_id?: string | null
          ordinal: number
          owner_tenant_id: string
          package_id?: string | null
          quantity_ml?: number | null
          review_record: Json
          source_event_id: string
          source_record: Json
          source_revision: string
          venue_id: string
        }
        Update: {
          batch_id?: string
          disposition?: string
          id?: string
          mapping_series_id?: string | null
          mapping_version_id?: string | null
          observation_id?: string | null
          ordinal?: number
          owner_tenant_id?: string
          package_id?: string | null
          quantity_ml?: number | null
          review_record?: Json
          source_event_id?: string
          source_record?: Json
          source_revision?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_import_v2_rows_batch_id_owner_tenant_id_venue_id_fkey"
            columns: ["batch_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_pos_import_v2_batches"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "pilot_pos_import_v2_rows_mapping_version_id_mapping_series_fkey"
            columns: [
              "mapping_version_id",
              "mapping_series_id",
              "owner_tenant_id",
              "venue_id",
            ]
            referencedRelation: "pilot_pos_mapping_versions"
            referencedColumns: [
              "id",
              "series_id",
              "owner_tenant_id",
              "venue_id",
            ]
          },
          {
            foreignKeyName: "pilot_pos_import_v2_rows_observation_id_owner_tenant_id_ve_fkey"
            columns: ["observation_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_pos_observations"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "pilot_pos_import_v2_rows_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_import_v2_rows_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
        ]
      }
      pilot_pos_links: {
        Row: {
          id: string
          linked_at: string
          observation_id: string
          operation_id: string
          owner_tenant_id: string
          physical_event_id: string
          venue_id: string
        }
        Insert: {
          id: string
          linked_at: string
          observation_id: string
          operation_id: string
          owner_tenant_id: string
          physical_event_id: string
          venue_id: string
        }
        Update: {
          id?: string
          linked_at?: string
          observation_id?: string
          operation_id?: string
          owner_tenant_id?: string
          physical_event_id?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_links_observation_id_owner_tenant_id_fkey"
            columns: ["observation_id", "owner_tenant_id"]
            referencedRelation: "pilot_pos_observations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pos_links_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pos_links_physical_event_id_fkey"
            columns: ["physical_event_id"]
            referencedRelation: "physical_stock_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_links_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_pos_mapping_bindings: {
        Row: {
          binding_record: Json
          observation_id: string
          owner_tenant_id: string
          recorded_at: string
          reviewed_head_version_id: string
          series_id: string
          venue_id: string
          version_id: string
        }
        Insert: {
          binding_record: Json
          observation_id: string
          owner_tenant_id: string
          recorded_at: string
          reviewed_head_version_id: string
          series_id: string
          venue_id: string
          version_id: string
        }
        Update: {
          binding_record?: Json
          observation_id?: string
          owner_tenant_id?: string
          recorded_at?: string
          reviewed_head_version_id?: string
          series_id?: string
          venue_id?: string
          version_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_mapping_bindings_observation_id_owner_tenant_id__fkey"
            columns: ["observation_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_pos_observations"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "pilot_pos_mapping_bindings_reviewed_head_version_id_series_fkey"
            columns: [
              "reviewed_head_version_id",
              "series_id",
              "owner_tenant_id",
              "venue_id",
            ]
            referencedRelation: "pilot_pos_mapping_versions"
            referencedColumns: [
              "id",
              "series_id",
              "owner_tenant_id",
              "venue_id",
            ]
          },
          {
            foreignKeyName: "pilot_pos_mapping_bindings_version_id_series_id_owner_tena_fkey"
            columns: ["version_id", "series_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_pos_mapping_versions"
            referencedColumns: [
              "id",
              "series_id",
              "owner_tenant_id",
              "venue_id",
            ]
          },
        ]
      }
      pilot_pos_mapping_series: {
        Row: {
          created_at: string
          creation_operation_id: string
          id: string
          owner_tenant_id: string
          source_item_id: string
          source_namespace: string
          source_unit: string
          venue_id: string
        }
        Insert: {
          created_at: string
          creation_operation_id: string
          id: string
          owner_tenant_id: string
          source_item_id: string
          source_namespace: string
          source_unit: string
          venue_id: string
        }
        Update: {
          created_at?: string
          creation_operation_id?: string
          id?: string
          owner_tenant_id?: string
          source_item_id?: string
          source_namespace?: string
          source_unit?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_mapping_series_creation_operation_id_owner_tenan_fkey"
            columns: ["creation_operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pos_mapping_series_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_pos_mapping_versions: {
        Row: {
          effective_from: string
          evidence: string
          expected_head_version_id: string | null
          id: string
          operation_id: string
          ordinal: number
          owner_tenant_id: string
          package_id: string
          recipe_denominator_units: number
          recipe_numerator_ml: number
          reviewed_at: string
          reviewer_actor_id: string
          series_id: string
          venue_id: string
        }
        Insert: {
          effective_from: string
          evidence: string
          expected_head_version_id?: string | null
          id: string
          operation_id: string
          ordinal: number
          owner_tenant_id: string
          package_id: string
          recipe_denominator_units: number
          recipe_numerator_ml: number
          reviewed_at: string
          reviewer_actor_id: string
          series_id: string
          venue_id: string
        }
        Update: {
          effective_from?: string
          evidence?: string
          expected_head_version_id?: string | null
          id?: string
          operation_id?: string
          ordinal?: number
          owner_tenant_id?: string
          package_id?: string
          recipe_denominator_units?: number
          recipe_numerator_ml?: number
          reviewed_at?: string
          reviewer_actor_id?: string
          series_id?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_mapping_versions_expected_head_version_id_series_fkey"
            columns: [
              "expected_head_version_id",
              "series_id",
              "owner_tenant_id",
              "venue_id",
            ]
            referencedRelation: "pilot_pos_mapping_versions"
            referencedColumns: [
              "id",
              "series_id",
              "owner_tenant_id",
              "venue_id",
            ]
          },
          {
            foreignKeyName: "pilot_pos_mapping_versions_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pos_mapping_versions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_mapping_versions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "pilot_pos_mapping_versions_reviewer_actor_id_fkey"
            columns: ["reviewer_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_mapping_versions_series_id_owner_tenant_id_venue_fkey"
            columns: ["series_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_pos_mapping_series"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
        ]
      }
      pilot_pos_observations: {
        Row: {
          financial_status: string
          id: string
          occurred_at: string
          operation_id: string
          owner_tenant_id: string
          package_id: string
          payload_sha256: string
          provenance: string
          quantity_ml: number
          recorded_at: string
          source_event_id: string
          source_ref: string
          source_revision: string
          source_system: string
          venue_id: string
        }
        Insert: {
          financial_status: string
          id: string
          occurred_at: string
          operation_id: string
          owner_tenant_id: string
          package_id: string
          payload_sha256: string
          provenance: string
          quantity_ml: number
          recorded_at: string
          source_event_id: string
          source_ref: string
          source_revision: string
          source_system: string
          venue_id: string
        }
        Update: {
          financial_status?: string
          id?: string
          occurred_at?: string
          operation_id?: string
          owner_tenant_id?: string
          package_id?: string
          payload_sha256?: string
          provenance?: string
          quantity_ml?: number
          recorded_at?: string
          source_event_id?: string
          source_ref?: string
          source_revision?: string
          source_system?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pos_observations_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pos_observations_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pos_observations_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "pilot_pos_observations_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_pour_comps: {
        Row: {
          id: string
          note: string | null
          operation_id: string
          owner_tenant_id: string
          pour_event_id: string
          reason_code: string
          recorded_at: string
          venue_id: string
        }
        Insert: {
          id: string
          note?: string | null
          operation_id: string
          owner_tenant_id: string
          pour_event_id: string
          reason_code: string
          recorded_at: string
          venue_id: string
        }
        Update: {
          id?: string
          note?: string | null
          operation_id?: string
          owner_tenant_id?: string
          pour_event_id?: string
          reason_code?: string
          recorded_at?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_pour_comps_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_pour_comps_pour_event_id_fkey"
            columns: ["pour_event_id"]
            referencedRelation: "physical_stock_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_pour_comps_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_producers: {
        Row: {
          canonical_key: string
          country_code: string | null
          created_at: string
          id: string
          name: string
          source_id: string
          source_system: string
        }
        Insert: {
          canonical_key: string
          country_code?: string | null
          created_at?: string
          id?: string
          name: string
          source_id: string
          source_system: string
        }
        Update: {
          canonical_key?: string
          country_code?: string | null
          created_at?: string
          id?: string
          name?: string
          source_id?: string
          source_system?: string
        }
        Relationships: []
      }
      pilot_receiving_cost_drafts: {
        Row: {
          actor_id: string
          created_at: string
          draft: Json
          id: string
          owner_tenant_id: string
          revision: number
          state: string
          submission: Json | null
          updated_at: string
          venue_id: string
        }
        Insert: {
          actor_id: string
          created_at: string
          draft: Json
          id: string
          owner_tenant_id: string
          revision: number
          state: string
          submission?: Json | null
          updated_at: string
          venue_id: string
        }
        Update: {
          actor_id?: string
          created_at?: string
          draft?: Json
          id?: string
          owner_tenant_id?: string
          revision?: number
          state?: string
          submission?: Json | null
          updated_at?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_receiving_cost_drafts_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_receiving_cost_drafts_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_releases: {
        Row: {
          canonical_key: string
          created_at: string
          id: string
          source_id: string
          source_system: string
          vintage_kind: string
          vintage_year: number | null
          wine_id: string
        }
        Insert: {
          canonical_key: string
          created_at?: string
          id?: string
          source_id: string
          source_system: string
          vintage_kind: string
          vintage_year?: number | null
          wine_id: string
        }
        Update: {
          canonical_key?: string
          created_at?: string
          id?: string
          source_id?: string
          source_system?: string
          vintage_kind?: string
          vintage_year?: number | null
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_releases_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["wine_id"]
          },
          {
            foreignKeyName: "pilot_releases_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "pilot_wines"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_setup_requests: {
        Row: {
          actor_id: string
          business_id: string
          created_at: string
          kind: string
          request: Json
          request_key: string
          result: Json
        }
        Insert: {
          actor_id: string
          business_id: string
          created_at?: string
          kind: string
          request: Json
          request_key: string
          result: Json
        }
        Update: {
          actor_id?: string
          business_id?: string
          created_at?: string
          kind?: string
          request?: Json
          request_key?: string
          result?: Json
        }
        Relationships: [
          {
            foreignKeyName: "pilot_setup_requests_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_setup_requests_business_id_fkey"
            columns: ["business_id"]
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_venue_place_creations: {
        Row: {
          actor_id: string
          kind: string
          name: string
          operation_id: string
          owner_tenant_id: string
          parent_place_id: string
          place_id: string
          recorded_at: string
          venue_id: string
        }
        Insert: {
          actor_id: string
          kind: string
          name: string
          operation_id: string
          owner_tenant_id: string
          parent_place_id: string
          place_id: string
          recorded_at: string
          venue_id: string
        }
        Update: {
          actor_id?: string
          kind?: string
          name?: string
          operation_id?: string
          owner_tenant_id?: string
          parent_place_id?: string
          place_id?: string
          recorded_at?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_venue_place_creations_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_venue_place_creations_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_venue_place_creations_parent_place_id_owner_tenant_i_fkey"
            columns: ["parent_place_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "pilot_venue_place_creations_place_id_owner_tenant_id_venue_fkey"
            columns: ["place_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id", "venue_id"]
          },
        ]
      }
      pilot_venue_sealed_moves: {
        Row: {
          actor_id: string
          after_state: Json
          before_state: Json
          bottle_id: string
          destination_place_id: string
          event_id: string
          lot_id: string
          movement_id: string
          operation_id: string
          owner_tenant_id: string
          package_id: string
          recorded_at: string
          source_place_id: string
          venue_id: string
        }
        Insert: {
          actor_id: string
          after_state: Json
          before_state: Json
          bottle_id: string
          destination_place_id: string
          event_id: string
          lot_id: string
          movement_id: string
          operation_id: string
          owner_tenant_id: string
          package_id: string
          recorded_at: string
          source_place_id: string
          venue_id: string
        }
        Update: {
          actor_id?: string
          after_state?: Json
          before_state?: Json
          bottle_id?: string
          destination_place_id?: string
          event_id?: string
          lot_id?: string
          movement_id?: string
          operation_id?: string
          owner_tenant_id?: string
          package_id?: string
          recorded_at?: string
          source_place_id?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_venue_sealed_moves_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_destination_place_id_owner_tenant_fkey"
            columns: ["destination_place_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_event_id_fkey"
            columns: ["event_id"]
            referencedRelation: "physical_stock_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_lot_id_owner_tenant_id_fkey"
            columns: ["lot_id", "owner_tenant_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_movement_id_owner_tenant_id_fkey"
            columns: ["movement_id", "owner_tenant_id"]
            referencedRelation: "stock_movements"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "pilot_venue_sealed_moves_source_place_id_owner_tenant_id_v_fkey"
            columns: ["source_place_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id", "venue_id"]
          },
        ]
      }
      pilot_venue_settings: {
        Row: {
          currency: string | null
          day_start_hour: number | null
          owner_tenant_id: string
          time_zone: string | null
          updated_at: string
          updated_by_actor_id: string
          venue_id: string
          version: number
        }
        Insert: {
          currency?: string | null
          day_start_hour?: number | null
          owner_tenant_id: string
          time_zone?: string | null
          updated_at: string
          updated_by_actor_id: string
          venue_id: string
          version: number
        }
        Update: {
          currency?: string | null
          day_start_hour?: number | null
          owner_tenant_id?: string
          time_zone?: string | null
          updated_at?: string
          updated_by_actor_id?: string
          venue_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "pilot_venue_settings_updated_by_actor_id_fkey"
            columns: ["updated_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_venue_settings_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_venues: {
        Row: {
          business_id: string
          created_at: string
          id: string
          name: string
        }
        Insert: {
          business_id: string
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          business_id?: string
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_venues_business_id_fkey"
            columns: ["business_id"]
            referencedRelation: "pilot_businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_wine_fact_assertions: {
        Row: {
          actor_ref: string
          canonical_payload: Json
          consent: boolean
          facts: Json
          id: string
          observed_at: string
          operation_key: string
          owner_tenant_id: string
          package_id: string
          payload_sha256: string
          recorded_at: string
          result: Json
          rights: string
          source_kind: string
          source_ref: string
          venue_id: string | null
        }
        Insert: {
          actor_ref: string
          canonical_payload: Json
          consent: boolean
          facts: Json
          id?: string
          observed_at: string
          operation_key: string
          owner_tenant_id: string
          package_id: string
          payload_sha256: string
          recorded_at: string
          result: Json
          rights: string
          source_kind: string
          source_ref: string
          venue_id?: string | null
        }
        Update: {
          actor_ref?: string
          canonical_payload?: Json
          consent?: boolean
          facts?: Json
          id?: string
          observed_at?: string
          operation_key?: string
          owner_tenant_id?: string
          package_id?: string
          payload_sha256?: string
          recorded_at?: string
          result?: Json
          rights?: string
          source_kind?: string
          source_ref?: string
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pilot_wine_fact_assertions_actor_ref_fkey"
            columns: ["actor_ref"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_wine_fact_assertions_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_wine_fact_assertions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_wine_fact_assertions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "pilot_wine_fact_assertions_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_wines: {
        Row: {
          canonical_key: string
          created_at: string
          id: string
          name: string
          producer_id: string
          source_id: string
          source_system: string
        }
        Insert: {
          canonical_key: string
          created_at?: string
          id?: string
          name: string
          producer_id: string
          source_id: string
          source_system: string
        }
        Update: {
          canonical_key?: string
          created_at?: string
          id?: string
          name?: string
          producer_id?: string
          source_id?: string
          source_system?: string
        }
        Relationships: [
          {
            foreignKeyName: "pilot_wines_producer_id_fkey"
            columns: ["producer_id"]
            referencedRelation: "pilot_producers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_wines_producer_id_fkey"
            columns: ["producer_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["producer_id"]
          },
        ]
      }
      post_items: {
        Row: {
          edition_id: string | null
          named_at: string
          position: number
          post_id: string
          wine_id: string
        }
        Insert: {
          edition_id?: string | null
          named_at: string
          position: number
          post_id: string
          wine_id: string
        }
        Update: {
          edition_id?: string | null
          named_at?: string
          position?: number
          post_id?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "post_items_edition_id_fkey"
            columns: ["edition_id"]
            referencedRelation: "wine_page_editions"
            referencedColumns: ["edition_id"]
          },
          {
            foreignKeyName: "post_items_post_id_fkey"
            columns: ["post_id"]
            referencedRelation: "posts"
            referencedColumns: ["post_id"]
          },
          {
            foreignKeyName: "post_items_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      posts: {
        Row: {
          audience: string
          author_member_id: string
          changed_at: string | null
          deleted_at: string | null
          page_id: string | null
          post_id: string
          posted_at: string
          team_id: string | null
          text: string | null
          version: number
        }
        Insert: {
          audience: string
          author_member_id: string
          changed_at?: string | null
          deleted_at?: string | null
          page_id?: string | null
          post_id?: string
          posted_at?: string
          team_id?: string | null
          text?: string | null
          version?: number
        }
        Update: {
          audience?: string
          author_member_id?: string
          changed_at?: string | null
          deleted_at?: string | null
          page_id?: string | null
          post_id?: string
          posted_at?: string
          team_id?: string | null
          text?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "posts_author_member_id_fkey"
            columns: ["author_member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "posts_page_id_fkey"
            columns: ["page_id"]
            referencedRelation: "producer_pages"
            referencedColumns: ["page_id"]
          },
          {
            foreignKeyName: "posts_team_id_fkey"
            columns: ["team_id"]
            referencedRelation: "producer_claims"
            referencedColumns: ["claim_id"]
          },
        ]
      }
      pour_events: {
        Row: {
          actor_user_id: string | null
          id: string
          kind: string
          ml_delta: number
          note: string | null
          occurred_at: string
          open_bottle_id: string | null
          restaurant_id: string
          wine_id: string
        }
        Insert: {
          actor_user_id?: string | null
          id?: string
          kind: string
          ml_delta: number
          note?: string | null
          occurred_at?: string
          open_bottle_id?: string | null
          restaurant_id: string
          wine_id: string
        }
        Update: {
          actor_user_id?: string | null
          id?: string
          kind?: string
          ml_delta?: number
          note?: string | null
          occurred_at?: string
          open_bottle_id?: string | null
          restaurant_id?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pour_events_open_bottle_id_fkey"
            columns: ["open_bottle_id"]
            referencedRelation: "open_bottles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pour_events_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pour_events_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      pricing_recommendations: {
        Row: {
          class: string
          computed_at: string
          evidence: Json
          id: string
          rationale: string
          restaurant_id: string
          timing: string | null
          wine_id: string
        }
        Insert: {
          class: string
          computed_at?: string
          evidence?: Json
          id?: string
          rationale: string
          restaurant_id: string
          timing?: string | null
          wine_id: string
        }
        Update: {
          class?: string
          computed_at?: string
          evidence?: Json
          id?: string
          rationale?: string
          restaurant_id?: string
          timing?: string | null
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pricing_recommendations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pricing_recommendations_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      producer_backfill_audit: {
        Row: {
          created_at: string
          id: string
          matched_words: number
          migration: string
          new_producer: string
          old_producer: string
          restaurant_id: string
          wine_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          matched_words: number
          migration?: string
          new_producer: string
          old_producer: string
          restaurant_id: string
          wine_id: string
        }
        Update: {
          created_at?: string
          id?: string
          matched_words?: number
          migration?: string
          new_producer?: string
          old_producer?: string
          restaurant_id?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "producer_backfill_audit_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "producer_backfill_audit_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      producer_claims: {
        Row: {
          claim_id: string
          decided_at: string | null
          made_at: string
          member_id: string
          page_id: string
          state: string
          state_since: string
          statement: string
        }
        Insert: {
          claim_id?: string
          decided_at?: string | null
          made_at?: string
          member_id: string
          page_id: string
          state?: string
          state_since?: string
          statement: string
        }
        Update: {
          claim_id?: string
          decided_at?: string | null
          made_at?: string
          member_id?: string
          page_id?: string
          state?: string
          state_since?: string
          statement?: string
        }
        Relationships: [
          {
            foreignKeyName: "producer_claims_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "producer_claims_page_id_fkey"
            columns: ["page_id"]
            referencedRelation: "producer_pages"
            referencedColumns: ["page_id"]
          },
        ]
      }
      producer_decisions: {
        Row: {
          claim_id: string
          decided_at: string
          decision: string
          decision_id: number
          moderator_actor_id: string
          moderator_member_id: string
          note: string
        }
        Insert: {
          claim_id: string
          decided_at?: string
          decision: string
          decision_id?: never
          moderator_actor_id: string
          moderator_member_id: string
          note: string
        }
        Update: {
          claim_id?: string
          decided_at?: string
          decision?: string
          decision_id?: never
          moderator_actor_id?: string
          moderator_member_id?: string
          note?: string
        }
        Relationships: [
          {
            foreignKeyName: "producer_decisions_claim_id_fkey"
            columns: ["claim_id"]
            referencedRelation: "producer_claims"
            referencedColumns: ["claim_id"]
          },
        ]
      }
      producer_history: {
        Row: {
          about_member: string | null
          act: string
          at: string
          by_member: string | null
          id: string
          item_id: string | null
          role: string | null
          team_id: string
        }
        Insert: {
          about_member?: string | null
          act: string
          at?: string
          by_member?: string | null
          id?: string
          item_id?: string | null
          role?: string | null
          team_id: string
        }
        Update: {
          about_member?: string | null
          act?: string
          at?: string
          by_member?: string | null
          id?: string
          item_id?: string | null
          role?: string | null
          team_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "producer_history_about_member_fkey"
            columns: ["about_member"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "producer_history_by_member_fkey"
            columns: ["by_member"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "producer_history_team_id_fkey"
            columns: ["team_id"]
            referencedRelation: "producer_claims"
            referencedColumns: ["claim_id"]
          },
        ]
      }
      producer_invites: {
        Row: {
          invite_id: string
          invited_at: string
          invited_by: string
          member_id: string
          page_id: string
          role: string
        }
        Insert: {
          invite_id?: string
          invited_at?: string
          invited_by: string
          member_id: string
          page_id: string
          role: string
        }
        Update: {
          invite_id?: string
          invited_at?: string
          invited_by?: string
          member_id?: string
          page_id?: string
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "producer_invites_invited_by_fkey"
            columns: ["invited_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "producer_invites_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "producer_invites_page_id_fkey"
            columns: ["page_id"]
            referencedRelation: "producer_pages"
            referencedColumns: ["page_id"]
          },
        ]
      }
      producer_pages: {
        Row: {
          about: string | null
          added_at: string
          added_by: string
          country: string
          name: string
          name_key: string
          page_id: string
          region: string | null
          search_words: string
          version: number
        }
        Insert: {
          about?: string | null
          added_at?: string
          added_by: string
          country: string
          name: string
          name_key?: string
          page_id?: string
          region?: string | null
          search_words?: string
          version?: number
        }
        Update: {
          about?: string | null
          added_at?: string
          added_by?: string
          country?: string
          name?: string
          name_key?: string
          page_id?: string
          region?: string | null
          search_words?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "producer_pages_added_by_fkey"
            columns: ["added_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      producer_places: {
        Row: {
          member_id: string
          place_id: string
          role: string
          since: string
          team_id: string
          until: string | null
        }
        Insert: {
          member_id: string
          place_id?: string
          role: string
          since?: string
          team_id: string
          until?: string | null
        }
        Update: {
          member_id?: string
          place_id?: string
          role?: string
          since?: string
          team_id?: string
          until?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "producer_places_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "producer_places_team_id_fkey"
            columns: ["team_id"]
            referencedRelation: "producer_claims"
            referencedColumns: ["claim_id"]
          },
        ]
      }
      producer_saves: {
        Row: {
          page_id: string
          part: string
          save_id: number
          saved_at: string
          saved_by: string
          team_id: string | null
          value: string | null
        }
        Insert: {
          page_id: string
          part: string
          save_id?: never
          saved_at?: string
          saved_by: string
          team_id?: string | null
          value?: string | null
        }
        Update: {
          page_id?: string
          part?: string
          save_id?: never
          saved_at?: string
          saved_by?: string
          team_id?: string | null
          value?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "producer_saves_page_id_fkey"
            columns: ["page_id"]
            referencedRelation: "producer_pages"
            referencedColumns: ["page_id"]
          },
          {
            foreignKeyName: "producer_saves_saved_by_fkey"
            columns: ["saved_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "producer_saves_team_id_fkey"
            columns: ["team_id"]
            referencedRelation: "producer_claims"
            referencedColumns: ["claim_id"]
          },
        ]
      }
      reason_codes: {
        Row: {
          active: boolean
          category: string
          code: string
          created_at: string
          id: string
          label: string
          restaurant_id: string
        }
        Insert: {
          active?: boolean
          category: string
          code: string
          created_at?: string
          id?: string
          label: string
          restaurant_id: string
        }
        Update: {
          active?: boolean
          category?: string
          code?: string
          created_at?: string
          id?: string
          label?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reason_codes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      receipt_line_dispositions: {
        Row: {
          condition_code: string
          id: string
          kind: string
          owner_tenant_id: string
          package_count: number
          receipt_line_id: string
        }
        Insert: {
          condition_code: string
          id?: string
          kind: string
          owner_tenant_id: string
          package_count: number
          receipt_line_id: string
        }
        Update: {
          condition_code?: string
          id?: string
          kind?: string
          owner_tenant_id?: string
          package_count?: number
          receipt_line_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey"
            columns: ["receipt_line_id", "owner_tenant_id"]
            referencedRelation: "receipt_lines"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      receipt_lines: {
        Row: {
          approval_id: string | null
          condition_note: string | null
          expected_package_id: string | null
          id: string
          identity_snapshot: Json
          owner_tenant_id: string
          package_volume_ml: number
          receipt_id: string
          received_package_id: string
          received_packages: number
          source_line_ref: string | null
          venue_id: string | null
        }
        Insert: {
          approval_id?: string | null
          condition_note?: string | null
          expected_package_id?: string | null
          id?: string
          identity_snapshot: Json
          owner_tenant_id: string
          package_volume_ml: number
          receipt_id: string
          received_package_id: string
          received_packages: number
          source_line_ref?: string | null
          venue_id?: string | null
        }
        Update: {
          approval_id?: string | null
          condition_note?: string | null
          expected_package_id?: string | null
          id?: string
          identity_snapshot?: Json
          owner_tenant_id?: string
          package_volume_ml?: number
          receipt_id?: string
          received_package_id?: string
          received_packages?: number
          source_line_ref?: string | null
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receipt_lines_approval_id_owner_tenant_id_venue_id_receive_fkey"
            columns: [
              "approval_id",
              "owner_tenant_id",
              "venue_id",
              "received_package_id",
            ]
            referencedRelation: "pilot_catalog_approvals"
            referencedColumns: ["id", "business_id", "venue_id", "package_id"]
          },
          {
            foreignKeyName: "receipt_lines_expected_package_id_fkey"
            columns: ["expected_package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_lines_expected_package_id_fkey"
            columns: ["expected_package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipt_lines_receipt_owner_fk"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_lines_receipt_owner_fk"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_lines_receipt_owner_fk"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_lines_received_package_id_fkey"
            columns: ["received_package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_lines_received_package_id_fkey"
            columns: ["received_package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
        ]
      }
      receipt_money_components: {
        Row: {
          amount_minor: number | null
          basis: string
          component_kind: string
          currency: string
          id: string
          normalization_status: string
          normalization_version: string | null
          owner_tenant_id: string
          receipt_id: string
          receipt_line_id: string | null
          recorded_at: string
          recorded_by_actor_id: string
          source_amount_text: string
          source_ref: string
        }
        Insert: {
          amount_minor?: number | null
          basis: string
          component_kind: string
          currency: string
          id?: string
          normalization_status: string
          normalization_version?: string | null
          owner_tenant_id: string
          receipt_id: string
          receipt_line_id?: string | null
          recorded_at: string
          recorded_by_actor_id: string
          source_amount_text: string
          source_ref: string
        }
        Update: {
          amount_minor?: number | null
          basis?: string
          component_kind?: string
          currency?: string
          id?: string
          normalization_status?: string
          normalization_version?: string | null
          owner_tenant_id?: string
          receipt_id?: string
          receipt_line_id?: string | null
          recorded_at?: string
          recorded_by_actor_id?: string
          source_amount_text?: string
          source_ref?: string
        }
        Relationships: [
          {
            foreignKeyName: "receipt_money_components_receipt_id_owner_tenant_id_fkey"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_money_components_receipt_id_owner_tenant_id_fkey"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_money_components_receipt_id_owner_tenant_id_fkey"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_money_components_receipt_line_id_receipt_id_owner__fkey"
            columns: ["receipt_line_id", "receipt_id", "owner_tenant_id"]
            referencedRelation: "receipt_lines"
            referencedColumns: ["id", "receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_money_components_recorded_by_actor_id_fkey"
            columns: ["recorded_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
        ]
      }
      receipts: {
        Row: {
          corrects_receipt_id: string | null
          destination_location_id: string
          id: string
          operation_id: string
          owner_tenant_id: string
          received_at: string
          received_by_actor_id: string
          source_ref: string
          source_system: string
          venue_id: string | null
        }
        Insert: {
          corrects_receipt_id?: string | null
          destination_location_id: string
          id?: string
          operation_id: string
          owner_tenant_id: string
          received_at: string
          received_by_actor_id: string
          source_ref: string
          source_system: string
          venue_id?: string | null
        }
        Update: {
          corrects_receipt_id?: string | null
          destination_location_id?: string
          id?: string
          operation_id?: string
          owner_tenant_id?: string
          received_at?: string
          received_by_actor_id?: string
          source_ref?: string
          source_system?: string
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receipts_corrects_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["corrects_receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipts_corrects_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["corrects_receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipts_corrects_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["corrects_receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipts_destination_location_id_owner_tenant_id_venue_id_fkey"
            columns: ["destination_location_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipts_location_owner_fk"
            columns: ["destination_location_id", "owner_tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "receipts_operation_id_owner_tenant_id_fkey"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipts_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipts_received_by_actor_id_fkey"
            columns: ["received_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
        ]
      }
      reconcile_actions: {
        Row: {
          action_type: string
          batch_id: string
          created_at: string
          id: string
          new_state: Json
          ordinal: number
          prior_state: Json
          restaurant_id: string
          subject_id: string
          subject_table: string
        }
        Insert: {
          action_type: string
          batch_id: string
          created_at?: string
          id?: string
          new_state: Json
          ordinal?: number
          prior_state: Json
          restaurant_id: string
          subject_id: string
          subject_table: string
        }
        Update: {
          action_type?: string
          batch_id?: string
          created_at?: string
          id?: string
          new_state?: Json
          ordinal?: number
          prior_state?: Json
          restaurant_id?: string
          subject_id?: string
          subject_table?: string
        }
        Relationships: [
          {
            foreignKeyName: "reconcile_actions_batch_id_fkey"
            columns: ["batch_id"]
            referencedRelation: "reconcile_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reconcile_actions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      reconcile_batches: {
        Row: {
          action_count: number
          created_at: string
          created_by: string | null
          id: string
          restaurant_id: string
          undone_at: string | null
          undone_by: string | null
        }
        Insert: {
          action_count?: number
          created_at?: string
          created_by?: string | null
          id?: string
          restaurant_id: string
          undone_at?: string | null
          undone_by?: string | null
        }
        Update: {
          action_count?: number
          created_at?: string
          created_by?: string | null
          id?: string
          restaurant_id?: string
          undone_at?: string | null
          undone_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reconcile_batches_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurants: {
        Row: {
          auto_eightysix_from_inventory: boolean
          created_at: string
          default_target_markup_ratio: number | null
          default_target_pour_cost_pct: number | null
          eightysix_ml_threshold: number
          eightysix_strategy: string
          id: string
          logo_url: string | null
          name: string
          updated_at: string
        }
        Insert: {
          auto_eightysix_from_inventory?: boolean
          created_at?: string
          default_target_markup_ratio?: number | null
          default_target_pour_cost_pct?: number | null
          eightysix_ml_threshold?: number
          eightysix_strategy?: string
          id?: string
          logo_url?: string | null
          name?: string
          updated_at?: string
        }
        Update: {
          auto_eightysix_from_inventory?: boolean
          created_at?: string
          default_target_markup_ratio?: number | null
          default_target_pour_cost_pct?: number | null
          eightysix_ml_threshold?: number
          eightysix_strategy?: string
          id?: string
          logo_url?: string | null
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      room_marks: {
        Row: {
          chat_id: string
          member_id: string
          seen_at: string
        }
        Insert: {
          chat_id: string
          member_id: string
          seen_at: string
        }
        Update: {
          chat_id?: string
          member_id?: string
          seen_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "room_marks_chat_id_fkey"
            columns: ["chat_id"]
            referencedRelation: "club_rooms"
            referencedColumns: ["chat_id"]
          },
          {
            foreignKeyName: "room_marks_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      scan_idempotency: {
        Row: {
          created_at: string
          key: string
          response_body: Json | null
          response_status: number | null
          restaurant_id: string
        }
        Insert: {
          created_at?: string
          key: string
          response_body?: Json | null
          response_status?: number | null
          restaurant_id: string
        }
        Update: {
          created_at?: string
          key?: string
          response_body?: Json | null
          response_status?: number | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scan_idempotency_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      scope_grants: {
        Row: {
          actor_id: string
          can_correct: boolean
          can_count: boolean
          can_manage_collection: boolean
          can_manage_places: boolean
          can_place_sealed: boolean
          can_receive: boolean
          can_reconcile_pos: boolean
          can_service: boolean
          can_view_catalog: boolean
          enter_cost: boolean
          granted_at: string
          granted_by_actor_id: string
          id: string
          revoked_at: string | null
          revoked_by_actor_id: string | null
          role_label: string
          scope_kind: string
          tenant_id: string
          tenant_kind: string
          venue_id: string | null
          view_cost: boolean
        }
        Insert: {
          actor_id: string
          can_correct?: boolean
          can_count?: boolean
          can_manage_collection?: boolean
          can_manage_places?: boolean
          can_place_sealed?: boolean
          can_receive?: boolean
          can_reconcile_pos?: boolean
          can_service?: boolean
          can_view_catalog?: boolean
          enter_cost?: boolean
          granted_at?: string
          granted_by_actor_id: string
          id?: string
          revoked_at?: string | null
          revoked_by_actor_id?: string | null
          role_label: string
          scope_kind: string
          tenant_id: string
          tenant_kind: string
          venue_id?: string | null
          view_cost?: boolean
        }
        Update: {
          actor_id?: string
          can_correct?: boolean
          can_count?: boolean
          can_manage_collection?: boolean
          can_manage_places?: boolean
          can_place_sealed?: boolean
          can_receive?: boolean
          can_reconcile_pos?: boolean
          can_service?: boolean
          can_view_catalog?: boolean
          enter_cost?: boolean
          granted_at?: string
          granted_by_actor_id?: string
          id?: string
          revoked_at?: string | null
          revoked_by_actor_id?: string | null
          role_label?: string
          scope_kind?: string
          tenant_id?: string
          tenant_kind?: string
          venue_id?: string | null
          view_cost?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "scope_grants_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scope_grants_granted_by_actor_id_fkey"
            columns: ["granted_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scope_grants_revoked_by_actor_id_fkey"
            columns: ["revoked_by_actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scope_grants_tenant_fk"
            columns: ["tenant_id", "tenant_kind"]
            referencedRelation: "tenants"
            referencedColumns: ["id", "kind"]
          },
          {
            foreignKeyName: "scope_grants_venue_tenant_fk"
            columns: ["venue_id", "tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      slot_events: {
        Row: {
          at: string
          bottle_id: string
          bottle_version: number
          event_id: string
          kind: string
          owner_tenant_id: string
          reason: string | null
          slot_name: string
          unit_id: string
          unit_name: string
        }
        Insert: {
          at: string
          bottle_id: string
          bottle_version: number
          event_id?: string
          kind: string
          owner_tenant_id: string
          reason?: string | null
          slot_name: string
          unit_id: string
          unit_name: string
        }
        Update: {
          at?: string
          bottle_id?: string
          bottle_version?: number
          event_id?: string
          kind?: string
          owner_tenant_id?: string
          reason?: string | null
          slot_name?: string
          unit_id?: string
          unit_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "slot_events_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "slot_events_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
        ]
      }
      slot_placements: {
        Row: {
          bottle_id: string
          column_number: number
          owner_tenant_id: string
          place_number: number
          row_number: number
          unit_id: string
        }
        Insert: {
          bottle_id: string
          column_number: number
          owner_tenant_id: string
          place_number: number
          row_number: number
          unit_id: string
        }
        Update: {
          bottle_id?: string
          column_number?: number
          owner_tenant_id?: string
          place_number?: number
          row_number?: number
          unit_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "slot_placements_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "slot_placements_bottle_id_owner_tenant_id_fkey"
            columns: ["bottle_id", "owner_tenant_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "slot_placements_unit_id_owner_tenant_id_fkey"
            columns: ["unit_id", "owner_tenant_id"]
            referencedRelation: "storage_units"
            referencedColumns: ["unit_id", "owner_tenant_id"]
          },
        ]
      }
      stock_accounts: {
        Row: {
          active: boolean
          custody_location_id: string | null
          id: string
          kind: string
          owner_tenant_id: string
          unit_kind: string
        }
        Insert: {
          active?: boolean
          custody_location_id?: string | null
          id?: string
          kind: string
          owner_tenant_id: string
          unit_kind: string
        }
        Update: {
          active?: boolean
          custody_location_id?: string | null
          id?: string
          kind?: string
          owner_tenant_id?: string
          unit_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_accounts_custody_location_id_owner_tenant_id_fkey"
            columns: ["custody_location_id", "owner_tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "stock_accounts_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_adjustments: {
        Row: {
          acting_user_id: string
          bottles: number
          created_at: string
          id: string
          kind: string
          ml: number
          note: string | null
          reason_code_id: string
          restaurant_id: string
          wine_id: string
        }
        Insert: {
          acting_user_id: string
          bottles?: number
          created_at?: string
          id?: string
          kind: string
          ml?: number
          note?: string | null
          reason_code_id: string
          restaurant_id: string
          wine_id: string
        }
        Update: {
          acting_user_id?: string
          bottles?: number
          created_at?: string
          id?: string
          kind?: string
          ml?: number
          note?: string | null
          reason_code_id?: string
          restaurant_id?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_adjustments_reason_code_id_fkey"
            columns: ["reason_code_id"]
            referencedRelation: "reason_codes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_adjustments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_adjustments_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_balances: {
        Row: {
          account_id: string
          lot_id: string
          owner_tenant_id: string
          posting_version: number
          quantity: number
          unit_kind: string
          updated_at: string
        }
        Insert: {
          account_id: string
          lot_id: string
          owner_tenant_id: string
          posting_version: number
          quantity: number
          unit_kind: string
          updated_at: string
        }
        Update: {
          account_id?: string
          lot_id?: string
          owner_tenant_id?: string
          posting_version?: number
          quantity?: number
          unit_kind?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_balances_account_id_owner_tenant_id_unit_kind_fkey"
            columns: ["account_id", "owner_tenant_id", "unit_kind"]
            referencedRelation: "stock_accounts"
            referencedColumns: ["id", "owner_tenant_id", "unit_kind"]
          },
          {
            foreignKeyName: "stock_balances_lot_id_owner_tenant_id_fkey"
            columns: ["lot_id", "owner_tenant_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      stock_conversions: {
        Row: {
          bottle_id: string
          movement_id: string
          opened_volume_ml: number
          packages_opened: number
          volume_per_package_ml: number
        }
        Insert: {
          bottle_id: string
          movement_id: string
          opened_volume_ml: number
          packages_opened: number
          volume_per_package_ml: number
        }
        Update: {
          bottle_id?: string
          movement_id?: string
          opened_volume_ml?: number
          packages_opened?: number
          volume_per_package_ml?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_conversions_bottle_id_fkey"
            columns: ["bottle_id"]
            referencedRelation: "physical_bottles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_conversions_bottle_id_fkey"
            columns: ["bottle_id"]
            referencedRelation: "pilot_stock_bottles"
            referencedColumns: ["bottle_id"]
          },
          {
            foreignKeyName: "stock_conversions_movement_id_fkey"
            columns: ["movement_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["correction_event_id"]
          },
          {
            foreignKeyName: "stock_conversions_movement_id_fkey"
            columns: ["movement_id"]
            referencedRelation: "stock_movements"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_lots: {
        Row: {
          best_before_date: string | null
          condition_state: string
          created_at: string
          id: string
          lineage_kind: string | null
          origin_disposition_id: string
          owner_tenant_id: string
          package_id: string
          package_volume_ml: number
          parent_lot_id: string | null
          source_lot_code: string | null
        }
        Insert: {
          best_before_date?: string | null
          condition_state: string
          created_at: string
          id?: string
          lineage_kind?: string | null
          origin_disposition_id: string
          owner_tenant_id: string
          package_id: string
          package_volume_ml: number
          parent_lot_id?: string | null
          source_lot_code?: string | null
        }
        Update: {
          best_before_date?: string | null
          condition_state?: string
          created_at?: string
          id?: string
          lineage_kind?: string | null
          origin_disposition_id?: string
          owner_tenant_id?: string
          package_id?: string
          package_volume_ml?: number
          parent_lot_id?: string | null
          source_lot_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_lots_origin_disposition_id_owner_tenant_id_fkey"
            columns: ["origin_disposition_id", "owner_tenant_id"]
            referencedRelation: "receipt_line_dispositions"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "stock_lots_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lots_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lots_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "stock_lots_parent_lot_id_fkey"
            columns: ["parent_lot_id"]
            referencedRelation: "pilot_stock_lots"
            referencedColumns: ["lot_id"]
          },
          {
            foreignKeyName: "stock_lots_parent_lot_id_fkey"
            columns: ["parent_lot_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["lot_id"]
          },
          {
            foreignKeyName: "stock_lots_parent_lot_id_fkey"
            columns: ["parent_lot_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_movements: {
        Row: {
          actor_id: string
          grant_id: string
          grant_scope_kind: string
          id: string
          kind: string
          occurred_at: string
          operation_id: string
          owner_tenant_id: string
          reason_code: string | null
          receipt_id: string
          reverses_movement_id: string | null
          source_ref: string
          venue_id: string | null
        }
        Insert: {
          actor_id: string
          grant_id: string
          grant_scope_kind: string
          id?: string
          kind: string
          occurred_at: string
          operation_id: string
          owner_tenant_id: string
          reason_code?: string | null
          receipt_id: string
          reverses_movement_id?: string | null
          source_ref: string
          venue_id?: string | null
        }
        Update: {
          actor_id?: string
          grant_id?: string
          grant_scope_kind?: string
          id?: string
          kind?: string
          occurred_at?: string
          operation_id?: string
          owner_tenant_id?: string
          reason_code?: string | null
          receipt_id?: string
          reverses_movement_id?: string | null
          source_ref?: string
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_movements_operation_id_owner_tenant_id_venue_id_acto_fkey"
            columns: [
              "operation_id",
              "owner_tenant_id",
              "venue_id",
              "actor_id",
              "grant_id",
              "grant_scope_kind",
            ]
            referencedRelation: "stock_operations"
            referencedColumns: [
              "id",
              "owner_tenant_id",
              "venue_id",
              "actor_id",
              "grant_id",
              "grant_scope_kind",
            ]
          },
          {
            foreignKeyName: "stock_movements_operation_owner_fk"
            columns: ["operation_id", "owner_tenant_id"]
            referencedRelation: "stock_operations"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "stock_movements_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "stock_movements_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "stock_movements_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "stock_movements_receipt_owner_fk"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "stock_movements_receipt_owner_fk"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "stock_movements_receipt_owner_fk"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "stock_movements_reverses_movement_id_owner_tenant_id_fkey"
            columns: ["reverses_movement_id", "owner_tenant_id"]
            referencedRelation: "stock_movements"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      stock_operations: {
        Row: {
          actor_id: string
          canonical_payload: Json
          committed_at: string
          grant_id: string
          grant_scope_kind: string
          id: string
          kind: string
          operation_key: string
          owner_tenant_id: string
          payload_sha256: string
          payload_version: number
          result: Json
          venue_id: string | null
        }
        Insert: {
          actor_id: string
          canonical_payload: Json
          committed_at: string
          grant_id: string
          grant_scope_kind: string
          id?: string
          kind: string
          operation_key: string
          owner_tenant_id: string
          payload_sha256: string
          payload_version: number
          result: Json
          venue_id?: string | null
        }
        Update: {
          actor_id?: string
          canonical_payload?: Json
          committed_at?: string
          grant_id?: string
          grant_scope_kind?: string
          id?: string
          kind?: string
          operation_key?: string
          owner_tenant_id?: string
          payload_sha256?: string
          payload_version?: number
          result?: Json
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_operations_actor_id_fkey"
            columns: ["actor_id"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_operations_grant_id_actor_id_owner_tenant_id_grant_s_fkey"
            columns: [
              "grant_id",
              "actor_id",
              "owner_tenant_id",
              "grant_scope_kind",
            ]
            referencedRelation: "scope_grants"
            referencedColumns: ["id", "actor_id", "tenant_id", "scope_kind"]
          },
          {
            foreignKeyName: "stock_operations_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_operations_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      stock_postings: {
        Row: {
          account_id: string
          id: string
          lot_id: string
          movement_id: string
          owner_tenant_id: string
          posting_ordinal: number
          quantity_delta: number
          unit_kind: string
        }
        Insert: {
          account_id: string
          id?: string
          lot_id: string
          movement_id: string
          owner_tenant_id: string
          posting_ordinal: number
          quantity_delta: number
          unit_kind: string
        }
        Update: {
          account_id?: string
          id?: string
          lot_id?: string
          movement_id?: string
          owner_tenant_id?: string
          posting_ordinal?: number
          quantity_delta?: number
          unit_kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_postings_account_id_owner_tenant_id_unit_kind_fkey"
            columns: ["account_id", "owner_tenant_id", "unit_kind"]
            referencedRelation: "stock_accounts"
            referencedColumns: ["id", "owner_tenant_id", "unit_kind"]
          },
          {
            foreignKeyName: "stock_postings_lot_id_owner_tenant_id_fkey"
            columns: ["lot_id", "owner_tenant_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "stock_postings_movement_id_owner_tenant_id_fkey"
            columns: ["movement_id", "owner_tenant_id"]
            referencedRelation: "stock_movements"
            referencedColumns: ["id", "owner_tenant_id"]
          },
        ]
      }
      storage_units: {
        Row: {
          corners: Json | null
          look: string
          made_at: string
          name: string
          owner_tenant_id: string
          photo_id: string | null
          place_id: string
          rows: Json
          unit_id: string
          version: number
        }
        Insert: {
          corners?: Json | null
          look: string
          made_at?: string
          name: string
          owner_tenant_id: string
          photo_id?: string | null
          place_id: string
          rows: Json
          unit_id?: string
          version?: number
        }
        Update: {
          corners?: Json | null
          look?: string
          made_at?: string
          name?: string
          owner_tenant_id?: string
          photo_id?: string | null
          place_id?: string
          rows?: Json
          unit_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "storage_units_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "personal_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "storage_units_place_id_owner_tenant_id_fkey"
            columns: ["place_id", "owner_tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
        ]
      }
      surface_switches: {
        Row: {
          changed_at: string
          is_on: boolean
          kind: string
        }
        Insert: {
          changed_at?: string
          is_on?: boolean
          kind: string
        }
        Update: {
          changed_at?: string
          is_on?: boolean
          kind?: string
        }
        Relationships: []
      }
      tenants: {
        Row: {
          archived_at: string | null
          created_at: string
          id: string
          kind: string
          name: string
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          id?: string
          kind: string
          name: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          id?: string
          kind?: string
          name?: string
        }
        Relationships: []
      }
      venues: {
        Row: {
          archived_at: string | null
          business_id: string
          created_at: string
          id: string
          name: string
        }
        Insert: {
          archived_at?: string | null
          business_id: string
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          archived_at?: string | null
          business_id?: string
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "venues_business_id_fkey"
            columns: ["business_id"]
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_aliases: {
        Row: {
          canonical_wine_id: string | null
          confidence: number | null
          created_at: string
          id: string
          match_method: string
          raw_cuvee: string | null
          raw_producer: string | null
          restaurant_id: string | null
          source: string
          wine_variant_id: string | null
        }
        Insert: {
          canonical_wine_id?: string | null
          confidence?: number | null
          created_at?: string
          id?: string
          match_method: string
          raw_cuvee?: string | null
          raw_producer?: string | null
          restaurant_id?: string | null
          source?: string
          wine_variant_id?: string | null
        }
        Update: {
          canonical_wine_id?: string | null
          confidence?: number | null
          created_at?: string
          id?: string
          match_method?: string
          raw_cuvee?: string | null
          raw_producer?: string | null
          restaurant_id?: string | null
          source?: string
          wine_variant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "wine_aliases_canonical_wine_id_fkey"
            columns: ["canonical_wine_id"]
            referencedRelation: "canonical_wines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_aliases_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_aliases_wine_variant_id_fkey"
            columns: ["wine_variant_id"]
            referencedRelation: "wine_variants"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_lineages: {
        Row: {
          canonical_wine_id: string | null
          created_at: string
          cuvee_norm: string
          id: string
          lwin7: string | null
          producer_norm: string
          restaurant_id: string
        }
        Insert: {
          canonical_wine_id?: string | null
          created_at?: string
          cuvee_norm: string
          id?: string
          lwin7?: string | null
          producer_norm: string
          restaurant_id: string
        }
        Update: {
          canonical_wine_id?: string | null
          created_at?: string
          cuvee_norm?: string
          id?: string
          lwin7?: string | null
          producer_norm?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_lineages_canonical_wine_id_fkey"
            columns: ["canonical_wine_id"]
            referencedRelation: "canonical_wines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_lineages_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_list_items: {
        Row: {
          blurb: string | null
          bottle_price: number | null
          created_at: string
          glass_pour_ml: number | null
          glass_price: number | null
          hidden: boolean
          id: string
          is_available: boolean
          name_override: string | null
          position: number
          pour_size_mode: string
          restaurant_id: string
          section_id: string
          tasting_note: string | null
          updated_at: string
          wine_id: string
        }
        Insert: {
          blurb?: string | null
          bottle_price?: number | null
          created_at?: string
          glass_pour_ml?: number | null
          glass_price?: number | null
          hidden?: boolean
          id?: string
          is_available?: boolean
          name_override?: string | null
          position?: number
          pour_size_mode?: string
          restaurant_id: string
          section_id: string
          tasting_note?: string | null
          updated_at?: string
          wine_id: string
        }
        Update: {
          blurb?: string | null
          bottle_price?: number | null
          created_at?: string
          glass_pour_ml?: number | null
          glass_price?: number | null
          hidden?: boolean
          id?: string
          is_available?: boolean
          name_override?: string | null
          position?: number
          pour_size_mode?: string
          restaurant_id?: string
          section_id?: string
          tasting_note?: string | null
          updated_at?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_list_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_list_items_section_id_fkey"
            columns: ["section_id"]
            referencedRelation: "wine_list_sections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_list_items_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_list_items_wine_restaurant_fkey"
            columns: ["wine_id", "restaurant_id"]
            referencedRelation: "wines"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      wine_list_sections: {
        Row: {
          created_at: string
          id: string
          name: string
          position: number
          wine_list_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          position?: number
          wine_list_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          position?: number
          wine_list_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_list_sections_wine_list_id_fkey"
            columns: ["wine_list_id"]
            referencedRelation: "wine_lists"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_lists: {
        Row: {
          archived: boolean
          created_at: string
          description: string | null
          id: string
          is_published: boolean
          last_published_at: string | null
          name: string
          restaurant_id: string
          show_bin_codes: boolean
          slug: string | null
          template: string
          theme: Json | null
          updated_at: string
        }
        Insert: {
          archived?: boolean
          created_at?: string
          description?: string | null
          id?: string
          is_published?: boolean
          last_published_at?: string | null
          name: string
          restaurant_id: string
          show_bin_codes?: boolean
          slug?: string | null
          template?: string
          theme?: Json | null
          updated_at?: string
        }
        Update: {
          archived?: boolean
          created_at?: string
          description?: string | null
          id?: string
          is_published?: boolean
          last_published_at?: string | null
          name?: string
          restaurant_id?: string
          show_bin_codes?: boolean
          slug?: string | null
          template?: string
          theme?: Json | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_lists_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_merge_decisions: {
        Row: {
          accepted: boolean
          decided_at: string
          decided_by: string
          merge_id: string
        }
        Insert: {
          accepted: boolean
          decided_at?: string
          decided_by: string
          merge_id: string
        }
        Update: {
          accepted?: boolean
          decided_at?: string
          decided_by?: string
          merge_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_merge_decisions_decided_by_fkey"
            columns: ["decided_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "wine_merge_decisions_merge_id_fkey"
            columns: ["merge_id"]
            referencedRelation: "wine_merges"
            referencedColumns: ["merge_id"]
          },
        ]
      }
      wine_merges: {
        Row: {
          ended_at: string | null
          goes_id: string
          merge_id: string
          stays_id: string
          suggested_at: string
          suggested_by: string
        }
        Insert: {
          ended_at?: string | null
          goes_id: string
          merge_id?: string
          stays_id: string
          suggested_at?: string
          suggested_by: string
        }
        Update: {
          ended_at?: string | null
          goes_id?: string
          merge_id?: string
          stays_id?: string
          suggested_at?: string
          suggested_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_merges_goes_id_fkey"
            columns: ["goes_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
          {
            foreignKeyName: "wine_merges_stays_id_fkey"
            columns: ["stays_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
          {
            foreignKeyName: "wine_merges_suggested_by_fkey"
            columns: ["suggested_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
        ]
      }
      wine_note_descriptors: {
        Row: {
          descriptor_slug: string
          note_id: string
          origin: string
        }
        Insert: {
          descriptor_slug: string
          note_id: string
          origin: string
        }
        Update: {
          descriptor_slug?: string
          note_id?: string
          origin?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_note_descriptors_descriptor_slug_fkey"
            columns: ["descriptor_slug"]
            referencedRelation: "descriptors"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "wine_note_descriptors_note_id_fkey"
            columns: ["note_id"]
            referencedRelation: "wine_notes"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_notes: {
        Row: {
          author_user_id: string | null
          body: string
          created_at: string
          id: string
          restaurant_id: string
          score: number | null
          tasted_on: string | null
          updated_at: string
          wine_id: string
        }
        Insert: {
          author_user_id?: string | null
          body: string
          created_at?: string
          id?: string
          restaurant_id: string
          score?: number | null
          tasted_on?: string | null
          updated_at?: string
          wine_id: string
        }
        Update: {
          author_user_id?: string | null
          body?: string
          created_at?: string
          id?: string
          restaurant_id?: string
          score?: number | null
          tasted_on?: string | null
          updated_at?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_notes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_notes_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wines"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_page_checks: {
        Row: {
          check_id: number
          checked_at: string
          checked_by: string
          dropped: string[]
          wine_id: string
        }
        Insert: {
          check_id?: never
          checked_at?: string
          checked_by: string
          dropped: string[]
          wine_id: string
        }
        Update: {
          check_id?: never
          checked_at?: string
          checked_by?: string
          dropped?: string[]
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_page_checks_checked_by_fkey"
            columns: ["checked_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "wine_page_checks_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      wine_page_editions: {
        Row: {
          added_at: string
          edition_id: string
          from_entry: boolean
          wine_id: string
          year: number | null
        }
        Insert: {
          added_at?: string
          edition_id?: string
          from_entry?: boolean
          wine_id: string
          year?: number | null
        }
        Update: {
          added_at?: string
          edition_id?: string
          from_entry?: boolean
          wine_id?: string
          year?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "wine_page_editions_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      wine_page_links: {
        Row: {
          linked_at: string
          linked_by: string
          owner_tenant_id: string
          release_id: string
          stands: boolean
          wine_id: string
        }
        Insert: {
          linked_at?: string
          linked_by: string
          owner_tenant_id: string
          release_id: string
          stands?: boolean
          wine_id: string
        }
        Update: {
          linked_at?: string
          linked_by?: string
          owner_tenant_id?: string
          release_id?: string
          stands?: boolean
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_page_links_linked_by_fkey"
            columns: ["linked_by"]
            referencedRelation: "actors"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_page_links_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_page_links_release_id_fkey"
            columns: ["release_id"]
            referencedRelation: "pilot_releases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_page_links_release_id_fkey"
            columns: ["release_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["release_id"]
          },
          {
            foreignKeyName: "wine_page_links_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      wine_pages: {
        Row: {
          added_at: string
          added_by: string
          checked: boolean
          country: string | null
          country_plain: string | null
          grapes: string[]
          grapes_plain: string[]
          merged_into: string | null
          name: string
          name_key: string
          name_plain: string
          producer: string
          producer_key: string
          producer_plain: string
          region: string | null
          region_plain: string | null
          style: string | null
          wine_id: string
          xwines_id: number | null
        }
        Insert: {
          added_at?: string
          added_by: string
          checked?: boolean
          country?: string | null
          country_plain?: string | null
          grapes?: string[]
          grapes_plain?: string[]
          merged_into?: string | null
          name: string
          name_key?: string
          name_plain?: string
          producer: string
          producer_key?: string
          producer_plain?: string
          region?: string | null
          region_plain?: string | null
          style?: string | null
          wine_id?: string
          xwines_id?: number | null
        }
        Update: {
          added_at?: string
          added_by?: string
          checked?: boolean
          country?: string | null
          country_plain?: string | null
          grapes?: string[]
          grapes_plain?: string[]
          merged_into?: string | null
          name?: string
          name_key?: string
          name_plain?: string
          producer?: string
          producer_key?: string
          producer_plain?: string
          region?: string | null
          region_plain?: string | null
          style?: string | null
          wine_id?: string
          xwines_id?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "wine_pages_added_by_fkey"
            columns: ["added_by"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "wine_pages_merged_into_fkey"
            columns: ["merged_into"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      wine_prices: {
        Row: {
          added_at: string
          amount_minor: number | null
          currency: string | null
          deleted_at: string | null
          edition_id: string | null
          member_id: string
          price_id: string
          seen_on: string | null
          shop: string | null
          wine_id: string
        }
        Insert: {
          added_at?: string
          amount_minor?: number | null
          currency?: string | null
          deleted_at?: string | null
          edition_id?: string | null
          member_id: string
          price_id?: string
          seen_on?: string | null
          shop?: string | null
          wine_id: string
        }
        Update: {
          added_at?: string
          amount_minor?: number | null
          currency?: string | null
          deleted_at?: string | null
          edition_id?: string | null
          member_id?: string
          price_id?: string
          seen_on?: string | null
          shop?: string | null
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_prices_edition_id_fkey"
            columns: ["edition_id"]
            referencedRelation: "wine_page_editions"
            referencedColumns: ["edition_id"]
          },
          {
            foreignKeyName: "wine_prices_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "wine_prices_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      wine_reference_notes: {
        Row: {
          body: string | null
          canonical_wine_id: string
          drink_window_end: number | null
          drink_window_start: number | null
          fetched_at: string
          id: string
          score: number | null
          score_scale: number | null
          source_kind: string
          source_name: string
          source_url: string
          vintage: number
        }
        Insert: {
          body?: string | null
          canonical_wine_id: string
          drink_window_end?: number | null
          drink_window_start?: number | null
          fetched_at: string
          id?: string
          score?: number | null
          score_scale?: number | null
          source_kind: string
          source_name: string
          source_url: string
          vintage: number
        }
        Update: {
          body?: string | null
          canonical_wine_id?: string
          drink_window_end?: number | null
          drink_window_start?: number | null
          fetched_at?: string
          id?: string
          score?: number | null
          score_scale?: number | null
          source_kind?: string
          source_name?: string
          source_url?: string
          vintage?: number
        }
        Relationships: [
          {
            foreignKeyName: "wine_reference_notes_canonical_wine_id_fkey"
            columns: ["canonical_wine_id"]
            referencedRelation: "canonical_wines"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_review_versions: {
        Row: {
          half_stars: number
          review_id: string
          text: string | null
          version: number
          written_at: string
        }
        Insert: {
          half_stars: number
          review_id: string
          text?: string | null
          version: number
          written_at: string
        }
        Update: {
          half_stars?: number
          review_id?: string
          text?: string | null
          version?: number
          written_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_review_versions_review_id_fkey"
            columns: ["review_id"]
            referencedRelation: "wine_reviews"
            referencedColumns: ["review_id"]
          },
        ]
      }
      wine_reviews: {
        Row: {
          audience: string
          changed_at: string | null
          deleted_at: string | null
          edition_id: string | null
          half_stars: number | null
          member_id: string
          review_id: string
          text: string | null
          version: number
          wine_id: string
          written_at: string
        }
        Insert: {
          audience: string
          changed_at?: string | null
          deleted_at?: string | null
          edition_id?: string | null
          half_stars?: number | null
          member_id: string
          review_id?: string
          text?: string | null
          version?: number
          wine_id: string
          written_at?: string
        }
        Update: {
          audience?: string
          changed_at?: string | null
          deleted_at?: string | null
          edition_id?: string | null
          half_stars?: number | null
          member_id?: string
          review_id?: string
          text?: string | null
          version?: number
          wine_id?: string
          written_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_reviews_edition_id_fkey"
            columns: ["edition_id"]
            referencedRelation: "wine_page_editions"
            referencedColumns: ["edition_id"]
          },
          {
            foreignKeyName: "wine_reviews_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "wine_reviews_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      wine_variants: {
        Row: {
          canonical_wine_id: string
          created_at: string
          display_name: string | null
          gtin: string | null
          id: string
          lwin11: string | null
          lwin16: string | null
          restaurant_id: string
          size_ml: number
          updated_at: string
          vintage: number | null
        }
        Insert: {
          canonical_wine_id: string
          created_at?: string
          display_name?: string | null
          gtin?: string | null
          id?: string
          lwin11?: string | null
          lwin16?: string | null
          restaurant_id: string
          size_ml?: number
          updated_at?: string
          vintage?: number | null
        }
        Update: {
          canonical_wine_id?: string
          created_at?: string
          display_name?: string | null
          gtin?: string | null
          id?: string
          lwin11?: string | null
          lwin16?: string | null
          restaurant_id?: string
          size_ml?: number
          updated_at?: string
          vintage?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "wine_variants_canonical_wine_id_fkey"
            columns: ["canonical_wine_id"]
            referencedRelation: "canonical_wines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wine_variants_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      wine_watches: {
        Row: {
          member_id: string
          seen_until: string
          since: string
          wine_id: string
        }
        Insert: {
          member_id: string
          seen_until: string
          since?: string
          wine_id: string
        }
        Update: {
          member_id?: string
          seen_until?: string
          since?: string
          wine_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wine_watches_member_id_fkey"
            columns: ["member_id"]
            referencedRelation: "member_profiles"
            referencedColumns: ["member_id"]
          },
          {
            foreignKeyName: "wine_watches_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "wine_pages"
            referencedColumns: ["wine_id"]
          },
        ]
      }
      wines: {
        Row: {
          alert_snoozed_until: string | null
          canonical_wine_id: string | null
          colour: string | null
          country: string | null
          created_at: string
          decant_minutes: number | null
          drink_window_basis: string | null
          drink_window_end: number | null
          drink_window_set_at: string | null
          drink_window_set_by: string | null
          drink_window_start: number | null
          eightysixed_at: string | null
          eightysixed_by: string | null
          enrichment_metadata: Json | null
          hero_image_url: string | null
          id: string
          is_eightysixed: boolean
          last_enriched_at: string | null
          lineage_id: string | null
          lwin_id: string | null
          lwin_match_score: number | null
          manual_overrides: string[] | null
          name: string
          overpaid_flag: boolean
          peak_year: number | null
          pricing_dismissed_until: string | null
          pricing_target_markup_ratio: number | null
          pricing_target_pour_cost_pct: number | null
          producer: string
          rating: number | null
          rating_source: string | null
          region: string | null
          restaurant_id: string
          retail_max: number | null
          retail_median: number | null
          retail_min: number | null
          retail_refreshed_at: string | null
          retail_retailer_count: number | null
          review_excerpt: string | null
          serving_temp_label: string | null
          serving_temp_max: number | null
          serving_temp_min: number | null
          size_ml: number
          tasting_notes: string | null
          updated_at: string
          varietal: string | null
          vintage: number | null
          wine_variant_id: string | null
        }
        Insert: {
          alert_snoozed_until?: string | null
          canonical_wine_id?: string | null
          colour?: string | null
          country?: string | null
          created_at?: string
          decant_minutes?: number | null
          drink_window_basis?: string | null
          drink_window_end?: number | null
          drink_window_set_at?: string | null
          drink_window_set_by?: string | null
          drink_window_start?: number | null
          eightysixed_at?: string | null
          eightysixed_by?: string | null
          enrichment_metadata?: Json | null
          hero_image_url?: string | null
          id?: string
          is_eightysixed?: boolean
          last_enriched_at?: string | null
          lineage_id?: string | null
          lwin_id?: string | null
          lwin_match_score?: number | null
          manual_overrides?: string[] | null
          name: string
          overpaid_flag?: boolean
          peak_year?: number | null
          pricing_dismissed_until?: string | null
          pricing_target_markup_ratio?: number | null
          pricing_target_pour_cost_pct?: number | null
          producer: string
          rating?: number | null
          rating_source?: string | null
          region?: string | null
          restaurant_id: string
          retail_max?: number | null
          retail_median?: number | null
          retail_min?: number | null
          retail_refreshed_at?: string | null
          retail_retailer_count?: number | null
          review_excerpt?: string | null
          serving_temp_label?: string | null
          serving_temp_max?: number | null
          serving_temp_min?: number | null
          size_ml?: number
          tasting_notes?: string | null
          updated_at?: string
          varietal?: string | null
          vintage?: number | null
          wine_variant_id?: string | null
        }
        Update: {
          alert_snoozed_until?: string | null
          canonical_wine_id?: string | null
          colour?: string | null
          country?: string | null
          created_at?: string
          decant_minutes?: number | null
          drink_window_basis?: string | null
          drink_window_end?: number | null
          drink_window_set_at?: string | null
          drink_window_set_by?: string | null
          drink_window_start?: number | null
          eightysixed_at?: string | null
          eightysixed_by?: string | null
          enrichment_metadata?: Json | null
          hero_image_url?: string | null
          id?: string
          is_eightysixed?: boolean
          last_enriched_at?: string | null
          lineage_id?: string | null
          lwin_id?: string | null
          lwin_match_score?: number | null
          manual_overrides?: string[] | null
          name?: string
          overpaid_flag?: boolean
          peak_year?: number | null
          pricing_dismissed_until?: string | null
          pricing_target_markup_ratio?: number | null
          pricing_target_pour_cost_pct?: number | null
          producer?: string
          rating?: number | null
          rating_source?: string | null
          region?: string | null
          restaurant_id?: string
          retail_max?: number | null
          retail_median?: number | null
          retail_min?: number | null
          retail_refreshed_at?: string | null
          retail_retailer_count?: number | null
          review_excerpt?: string | null
          serving_temp_label?: string | null
          serving_temp_max?: number | null
          serving_temp_min?: number | null
          size_ml?: number
          tasting_notes?: string | null
          updated_at?: string
          varietal?: string | null
          vintage?: number | null
          wine_variant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "wines_canonical_wine_id_fkey"
            columns: ["canonical_wine_id"]
            referencedRelation: "canonical_wines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wines_lineage_id_fkey"
            columns: ["lineage_id"]
            referencedRelation: "wine_lineages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wines_restaurant_id_fkey"
            columns: ["restaurant_id"]
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wines_variant_tenant_fk"
            columns: ["wine_variant_id", "restaurant_id"]
            referencedRelation: "wine_variants"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      write_allowances: {
        Row: {
          action: string
          hourly: number
        }
        Insert: {
          action: string
          hourly: number
        }
        Update: {
          action?: string
          hourly?: number
        }
        Relationships: []
      }
      xwines_catalog: {
        Row: {
          abv: number | null
          acidity: string | null
          body: string | null
          country: string | null
          country_code: string | null
          elaborate: string | null
          grapes: string[]
          harmonize: string[]
          has_non_vintage: boolean
          image_credit: string | null
          image_kind: string | null
          image_source: string | null
          image_url: string | null
          name: string
          rating_avg: number | null
          rating_count: number
          region_id: number | null
          region_name: string | null
          type: string | null
          vintages: number[]
          website: string | null
          wine_id: number
          winery_id: number | null
          winery_name: string | null
        }
        Insert: {
          abv?: number | null
          acidity?: string | null
          body?: string | null
          country?: string | null
          country_code?: string | null
          elaborate?: string | null
          grapes?: string[]
          harmonize?: string[]
          has_non_vintage?: boolean
          image_credit?: string | null
          image_kind?: string | null
          image_source?: string | null
          image_url?: string | null
          name: string
          rating_avg?: number | null
          rating_count?: number
          region_id?: number | null
          region_name?: string | null
          type?: string | null
          vintages?: number[]
          website?: string | null
          wine_id: number
          winery_id?: number | null
          winery_name?: string | null
        }
        Update: {
          abv?: number | null
          acidity?: string | null
          body?: string | null
          country?: string | null
          country_code?: string | null
          elaborate?: string | null
          grapes?: string[]
          harmonize?: string[]
          has_non_vintage?: boolean
          image_credit?: string | null
          image_kind?: string | null
          image_source?: string | null
          image_url?: string | null
          name?: string
          rating_avg?: number | null
          rating_count?: number
          region_id?: number | null
          region_name?: string | null
          type?: string | null
          vintages?: number[]
          website?: string | null
          wine_id?: number
          winery_id?: number | null
          winery_name?: string | null
        }
        Relationships: []
      }
      xwines_link_runs: {
        Row: {
          finished_at: string | null
          id: string
          notes: string | null
          params: Json
          rule_version: string
          started_at: string
        }
        Insert: {
          finished_at?: string | null
          id?: string
          notes?: string | null
          params: Json
          rule_version: string
          started_at?: string
        }
        Update: {
          finished_at?: string | null
          id?: string
          notes?: string | null
          params?: Json
          rule_version?: string
          started_at?: string
        }
        Relationships: []
      }
      xwines_vintage_ratings: {
        Row: {
          rating_avg: number
          rating_count: number
          vintage: number
          wine_id: number
        }
        Insert: {
          rating_avg: number
          rating_count: number
          vintage: number
          wine_id: number
        }
        Update: {
          rating_avg?: number
          rating_count?: number
          vintage?: number
          wine_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "xwines_vintage_ratings_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "xwines_catalog"
            referencedColumns: ["wine_id"]
          },
        ]
      }
    }
    Views: {
      collection_wines: {
        Row: {
          identity_snapshot: Json | null
          owner_tenant_id: string | null
          package_id: string | null
        }
        Insert: {
          identity_snapshot?: never
          owner_tenant_id?: string | null
          package_id?: string | null
        }
        Update: {
          identity_snapshot?: never
          owner_tenant_id?: string | null
          package_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "collection_identity_assertions_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "personal_contexts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_identity_assertions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_identity_assertions_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
        ]
      }
      pilot_receipt_history: {
        Row: {
          correction_event_id: string | null
          corrects_receipt_id: string | null
          identity_snapshot: Json | null
          owner_tenant_id: string | null
          package_count: number | null
          package_id: string | null
          package_volume_ml: number | null
          receipt_id: string | null
          received_at: string | null
          reversed: boolean | null
          reversed_at: string | null
          source_ref: string | null
          venue_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receipt_lines_received_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_lines_received_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "receipts_corrects_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["corrects_receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipts_corrects_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["corrects_receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipts_corrects_receipt_id_owner_tenant_id_venue_id_fkey"
            columns: ["corrects_receipt_id", "owner_tenant_id", "venue_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id", "venue_id"]
          },
          {
            foreignKeyName: "receipts_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_stock_bottles: {
        Row: {
          bottle_id: string | null
          captured_capacity_ml: number | null
          custody_location_id: string | null
          identity_snapshot: Json | null
          location_label: string | null
          lot_id: string | null
          owner_tenant_id: string | null
          package_id: string | null
          remaining_ml: number | null
          state_version: number | null
          status: string | null
          venue_id: string | null
          wine_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "physical_bottles_custody_location_id_owner_tenant_id_fkey"
            columns: ["custody_location_id", "owner_tenant_id"]
            referencedRelation: "custody_locations"
            referencedColumns: ["id", "tenant_id"]
          },
          {
            foreignKeyName: "physical_bottles_lot_id_owner_tenant_id_fkey"
            columns: ["lot_id", "owner_tenant_id"]
            referencedRelation: "stock_lots"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "physical_bottles_venue_id_owner_tenant_id_fkey"
            columns: ["venue_id", "owner_tenant_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
          {
            foreignKeyName: "physical_bottles_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["wine_id"]
          },
          {
            foreignKeyName: "physical_bottles_wine_id_fkey"
            columns: ["wine_id"]
            referencedRelation: "pilot_wines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lots_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lots_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
        ]
      }
      pilot_stock_lots: {
        Row: {
          custody_location_id: string | null
          identity_snapshot: Json | null
          location_label: string | null
          lot_id: string | null
          materialized_count: number | null
          owner_tenant_id: string | null
          package_count: number | null
          package_volume_ml: number | null
          venue_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receipts_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pilot_v1_approved_catalog: {
        Row: {
          approval_id: string | null
          approval_source_system: string | null
          approved_at: string | null
          business_id: string | null
          business_name: string | null
          country_code: string | null
          effective_from: string | null
          effective_to: string | null
          package_canonical_key: string | null
          package_id: string | null
          package_kind: string | null
          package_source_id: string | null
          package_source_system: string | null
          producer_canonical_key: string | null
          producer_id: string | null
          producer_name: string | null
          producer_source_id: string | null
          producer_source_system: string | null
          release_canonical_key: string | null
          release_id: string | null
          release_source_id: string | null
          release_source_system: string | null
          source_ref: string | null
          venue_id: string | null
          venue_name: string | null
          vintage_kind: string | null
          vintage_year: number | null
          volume_ml: number | null
          wine_canonical_key: string | null
          wine_id: string | null
          wine_name: string | null
          wine_source_id: string | null
          wine_source_system: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pilot_catalog_approvals_venue_business_fk"
            columns: ["venue_id", "business_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      pilot_v1_approved_catalog_cost: {
        Row: {
          approval_id: string | null
          business_id: string | null
          cost_basis: string | null
          cost_minor: number | null
          currency: string | null
          effective_at: string | null
          package_id: string | null
          venue_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pilot_approval_costs_approval_id_fkey"
            columns: ["approval_id"]
            referencedRelation: "pilot_catalog_approvals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_approval_costs_approval_id_fkey"
            columns: ["approval_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["approval_id"]
          },
          {
            foreignKeyName: "pilot_catalog_approvals_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pilot_catalog_approvals_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
          {
            foreignKeyName: "pilot_catalog_approvals_venue_business_fk"
            columns: ["venue_id", "business_id"]
            referencedRelation: "venues"
            referencedColumns: ["id", "business_id"]
          },
        ]
      }
      stock_cellar: {
        Row: {
          condition_state: string | null
          custody_location_id: string | null
          identity_snapshot: Json | null
          lot_id: string | null
          owner_tenant_id: string | null
          package_count: number | null
          package_id: string | null
          package_volume_ml: number | null
          posting_version: number | null
          receipt_id: string | null
          received_at: string | null
          source_ref: string | null
          venue_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receipts_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lots_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lots_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "pilot_v1_approved_catalog"
            referencedColumns: ["package_id"]
          },
        ]
      }
      stock_receipt_costs: {
        Row: {
          amount_minor: number | null
          basis: string | null
          component_kind: string | null
          currency: string | null
          id: string | null
          normalization_status: string | null
          normalization_version: string | null
          owner_tenant_id: string | null
          receipt_id: string | null
          receipt_line_id: string | null
          recorded_at: string | null
          source_amount_text: string | null
          venue_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receipt_money_components_receipt_id_owner_tenant_id_fkey"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "pilot_receipt_history"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_money_components_receipt_id_owner_tenant_id_fkey"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "receipts"
            referencedColumns: ["id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_money_components_receipt_id_owner_tenant_id_fkey"
            columns: ["receipt_id", "owner_tenant_id"]
            referencedRelation: "stock_cellar"
            referencedColumns: ["receipt_id", "owner_tenant_id"]
          },
          {
            foreignKeyName: "receipt_money_components_receipt_line_id_receipt_id_owner__fkey"
            columns: ["receipt_line_id", "receipt_id", "owner_tenant_id"]
            referencedRelation: "receipt_lines"
            referencedColumns: ["id", "receipt_id", "owner_tenant_id"]
          },
        ]
      }
    }
    Functions: {
      accept_chat: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      add_comment: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      add_manual_overrides: {
        Args: { p_fields: string[]; p_wine_id: string }
        Returns: undefined
      }
      add_wine_page: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      add_wine_vintage: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      answer_enquiry: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      answer_follow: {
        Args: {
          p_accept: boolean
          p_member_id: string
          p_operation_key: string
        }
        Returns: Json
      }
      apply_import_batch_chunk: {
        Args: { p_batch_id: string; p_limit?: number }
        Returns: {
          error_message: string
          inventory_item_id: string
          outcome: string
          row_id: string
          row_number: number
        }[]
      }
      backfill_wine_identity: {
        Args: { p_restaurant_id?: string }
        Returns: number
      }
      change_audience: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      check_wine_page: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      claim_invoice_extract_job: {
        Args: { p_worker_id: string }
        Returns: {
          attempt_count: number
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          created_by: string | null
          error_code: string | null
          error_message: string | null
          finished_at: string | null
          id: string
          idempotency_key: string | null
          job_type: string
          max_attempts: number
          metadata: Json
          restaurant_id: string
          result: Json
          run_after: string
          started_at: string | null
          status: string
          subject_id: string | null
          subject_table: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "background_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_media_removals: { Args: { p_limit: number }; Returns: string[] }
      cleanup_scan_idempotency: { Args: never; Returns: undefined }
      close_membership: { Args: { p_operation_key: string }; Returns: Json }
      close_open_bottle: {
        Args: {
          p_actual_remaining_ml: number
          p_reason_code_id?: string
          p_wine_id: string
          p_written_off_ml?: number
        }
        Returns: {
          actual_remaining_ml: number
          closed_at: string
          closed_by: string | null
          id: string
          open_bottle_id: string | null
          opened_at: string | null
          preservation_method: string
          reason_code_id: string | null
          restaurant_id: string
          theoretical_remaining_ml: number
          variance_ml: number | null
          wine_id: string
          written_off_ml: number
        }
        SetofOptions: {
          from: "*"
          to: "bottle_closeouts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      confirm_media_removed: {
        Args: { p_media_ids: string[] }
        Returns: string[]
      }
      confirm_member_age: {
        Args: {
          p_age_version: string
          p_country: string
          p_old_enough: boolean
          p_operation_key: string
        }
        Returns: Json
      }
      correct_personal_wine_year: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      corrected_years: { Args: never; Returns: Json }
      count_import_batch_rows: {
        Args: { p_batch_id: string }
        Returns: {
          applied: number
          eligible_not_applied: number
          excluded: number
          pending: number
          total: number
        }[]
      }
      create_import_batch: {
        Args: {
          p_chunk_index?: number
          p_chunk_total?: number
          p_content_sha256?: string
          p_created_by: string
          p_filename: string
          p_restaurant_id: string
          p_rows: Json
          p_session_id?: string
          p_source_sha256?: string
          p_total_rows: number
        }
        Returns: Json
      }
      create_post: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      decide_case: {
        Args: {
          p_action: string
          p_days: number
          p_item: string
          p_kind: string
          p_note: string
          p_operation_key: string
          p_rule: string
          p_seen_decisions: number
          p_seen_reports: number
          p_seen_suspensions: number
        }
        Returns: Json
      }
      decide_wine_merge: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      delete_comment: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      delete_invoice_scan: { Args: { p_scan_id: string }; Returns: Json }
      delete_media: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      delete_message: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      delete_post: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      dismiss_pricing_alert: {
        Args: { p_days?: number; p_wine_id: string }
        Returns: string
      }
      end_listing: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      enqueue_invoice_extract_job: {
        Args: { p_restaurant_id: string; p_scan_id: string }
        Returns: {
          created: boolean
          job_id: string
        }[]
      }
      enrich_wines_batch: {
        Args: { p_enrichments: Json; p_restaurant_id: string }
        Returns: number
      }
      find_members: { Args: { p_handle: string }; Returns: Json }
      find_or_create_wine: {
        Args: {
          p_country?: string
          p_name: string
          p_producer: string
          p_region?: string
          p_restaurant_id: string
          p_size_ml?: number
          p_varietal?: string
          p_vintage?: number
        }
        Returns: string
      }
      find_or_create_wines_batch: {
        Args: { p_restaurant_id: string; p_wines: Json }
        Returns: string[]
      }
      finish_media_upload: {
        Args: { p_media_id: string; p_stored: Json }
        Returns: Json
      }
      follow_member: {
        Args: { p_member_id: string; p_operation_key: string }
        Returns: Json
      }
      generate_slug: { Args: { input: string }; Returns: string }
      identity_normalize_text: { Args: { raw: string }; Returns: string }
      immutable_unaccent: { Args: { "": string }; Returns: string }
      is_member: { Args: { r_id: string }; Returns: boolean }
      is_member_with_role: {
        Args: {
          r_id: string
          required: Database["public"]["Enums"]["membership_role"]
        }
        Returns: boolean
      }
      join_terroir: {
        Args: {
          p_age_version: string
          p_agreed: boolean
          p_consent_version: string
          p_country: string
          p_display_name: string
          p_handle: string
          p_old_enough: boolean
          p_operation_key: string
        }
        Returns: Json
      }
      leave_chat: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      link_own_wine: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      list_open_bottle_items: {
        Args: { p_restaurant_id: string }
        Returns: {
          glass_pour_ml: number
          name: string
          open_remaining_ml: number
          opened_at: string
          pour_size_mode: string
          producer: string
          sealed_count: number
          size_ml: number
          vintage: number
          wine_id: string
          wine_list_item_id: string
        }[]
      }
      lwin_search: {
        Args: { p_limit?: number; p_query: string }
        Returns: {
          colour: string | null
          country: string | null
          display_name: string
          lwin_id: string
          producer: string | null
          region: string | null
          type: string | null
          varietal: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "lwin_catalog"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      make_offer: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      mark_chat_seen: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      mark_notices_seen: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      mark_story_read: {
        Args: { p_operation_key: string; p_read_to: string; p_wine_id: string }
        Returns: Json
      }
      match_lwin: {
        Args: { p_name: string; p_producer: string; p_threshold?: number }
        Returns: {
          colour: string
          country: string
          display_name: string
          lwin_id: string
          producer: string
          region: string
          score: number
          varietal: string
        }[]
      }
      match_lwin_batch: {
        Args: { p_wine_ids: string[] }
        Returns: {
          lwin_id: string
          score: number
          wine_id: string
        }[]
      }
      match_lwin_bulk: {
        Args: { p_queries: Json; p_threshold?: number }
        Returns: {
          colour: string
          country: string
          display_name: string
          idx: number
          lwin_id: string
          producer: string
          region: string
          score: number
          varietal: string
        }[]
      }
      match_xwines: {
        Args: {
          p_limit?: number
          p_name: string
          p_producer: string
          p_threshold?: number
        }
        Returns: {
          country: string
          name: string
          name_score: number
          producer_score: number
          region_name: string
          score: number
          type: string
          wine_id: number
          winery_name: string
        }[]
      }
      member_restaurant_ids: { Args: never; Returns: string[] }
      member_restaurant_ids_with_role: {
        Args: { required: Database["public"]["Enums"]["membership_role"] }
        Returns: string[]
      }
      merge_canonical_wines: {
        Args: { p_source_id: string; p_target_id: string }
        Returns: Json
      }
      merge_wines: {
        Args: { p_source_wine_id: string; p_target_wine_id: string }
        Returns: Json
      }
      open_member_signup: { Args: { p_account_id: string }; Returns: undefined }
      pilot_agent_catalog_candidates: {
        Args: {
          p_business_id: string
          p_limit: number
          p_venue_id: string
          p_words: string[]
        }
        Returns: Json
      }
      pilot_agent_confirm: {
        Args: {
          p_business_id: string
          p_digest: string
          p_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_agent_conversation_begin: {
        Args: {
          p_business_id: string
          p_conversation_id: string
          p_person_text: string
          p_request_hash: string
          p_start_key: string
          p_turn: number
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_agent_conversation_complete: {
        Args: {
          p_business_id: string
          p_conversation_id: string
          p_proposal_id: string
          p_reply_text: string
          p_request_hash: string
          p_result_kind: string
          p_status: string
          p_turn: number
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_agent_conversation_forget: {
        Args: {
          p_business_id: string
          p_conversation_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_agent_list_proposals: {
        Args: { p_tenant_id: string; p_venue_id: string }
        Returns: Json
      }
      pilot_agent_list_proposals_by_kind: {
        Args: { p_kinds: string[]; p_tenant_id: string; p_venue_id: string }
        Returns: Json
      }
      pilot_agent_propose: {
        Args: {
          p_agent_role: string
          p_business_id: string
          p_id: string
          p_kind: string
          p_payload: Json
          p_proposer: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_agent_read_proposal_cost: {
        Args: { p_business_id: string; p_id: string; p_venue_id: string }
        Returns: Json
      }
      pilot_agent_reject: {
        Args: {
          p_business_id: string
          p_digest: string
          p_id: string
          p_reason: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_agent_undo: {
        Args: {
          p_business_id: string
          p_digest: string
          p_id: string
          p_reason: string
          p_undo_key: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_agent_view_proposal: {
        Args: { p_business_id: string; p_id: string; p_venue_id: string }
        Returns: Json
      }
      pilot_assert_wine_facts: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_begin_count: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_collection_object_owner: {
        Args: { p_name: string }
        Returns: boolean
      }
      pilot_commit_batch_move: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_collection: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_count: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_physical_service: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_pos: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_pos_import: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_pos_mapping: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_pour_comp: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_prepared_receiving_cost: {
        Args: {
          p_business_id: string
          p_id: string
          p_revision: number
          p_submission: Json
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_receipt: {
        Args: {
          p_business_id: string
          p_command: Json
          p_operation_key: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_venue_place: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_commit_write_off: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_import_cellar: {
        Args: {
          p_business_id: string
          p_lines: Json
          p_source: Json
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_materialize_bottles: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_materialize_bottles_batch: {
        Args: {
          p_command: Json
          p_operation_key: string
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_pos_import_visible: {
        Args: { p_owner: string; p_venue: string }
        Returns: boolean
      }
      pilot_read_bottle_history: {
        Args: {
          p_actor_id: string
          p_after_event_id?: string
          p_after_recorded_at?: string
          p_bottle_id: string
          p_limit?: number
          p_tenant_id: string
          p_venue_id: string
        }
        Returns: {
          actor_ref: string
          after_state: Json
          before_state: Json
          bottle_id: string
          custody_location_id: string
          event_kind: string
          id: string
          lot_id: string
          occurred_at: string
          operation_key: string
          owner_tenant_id: string
          recorded_at: string
          reverses_event_id: string
          venue_id: string
        }[]
      }
      pilot_read_losses: {
        Args: {
          p_from: string
          p_limit?: number
          p_tenant_id: string
          p_to: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_read_operation: {
        Args: {
          p_business_id: string
          p_operation_key: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_read_receiving_cost_draft: {
        Args: { p_business_id: string; p_id?: string; p_venue_id: string }
        Returns: Json
      }
      pilot_read_venue_settings: {
        Args: { p_business_id: string; p_venue_id: string }
        Returns: Json
      }
      pilot_receipt_corrections: {
        Args: {
          p_business_id: string
          p_receipt_ids: string[]
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_setup_add_venue: {
        Args: {
          p_business_id: string
          p_places: Json
          p_request_key: string
          p_venue_name: string
        }
        Returns: Json
      }
      pilot_setup_add_wines: {
        Args: {
          p_business_id: string
          p_request_key: string
          p_venue_id: string
          p_wines: Json
        }
        Returns: Json
      }
      pilot_setup_create_restaurant: {
        Args: {
          p_business_name: string
          p_places: Json
          p_request_key: string
          p_venue_name: string
        }
        Returns: Json
      }
      pilot_setup_save_venue_settings: {
        Args: {
          p_business_id: string
          p_expected_version: number
          p_request_key: string
          p_settings: Json
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_setup_status: { Args: never; Returns: Json }
      pilot_setup_update_venue: {
        Args: {
          p_business_id: string
          p_places: Json
          p_venue_id: string
          p_venue_name: string
        }
        Returns: Json
      }
      pilot_stock_live_bottles: {
        Args: { p_business_id: string; p_cap: number; p_venue_id: string }
        Returns: Json
      }
      pilot_stock_scope_visible: {
        Args: { p_tenant_id: string; p_venue_id: string }
        Returns: boolean
      }
      pilot_stock_summary: {
        Args: {
          p_after: string
          p_business_id: string
          p_limit: number
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_team_list: { Args: { p_business_id: string }; Returns: Json }
      pilot_team_revoke: {
        Args: { p_business_id: string; p_grant_id: string }
        Returns: Json
      }
      pilot_team_set_access: {
        Args: {
          p_business_id: string
          p_email: string
          p_role: string
          p_venue_id: string
        }
        Returns: Json
      }
      pilot_write_receiving_cost_draft: {
        Args: {
          p_action: string
          p_business_id: string
          p_expected_revision: number
          p_id: string
          p_value: Json
          p_venue_id: string
        }
        Returns: Json
      }
      public_club_events: { Args: { p_query: Json }; Returns: Json }
      public_clubs: { Args: { p_query: Json }; Returns: Json }
      public_comments: {
        Args: { p_after: string; p_post_id: string }
        Returns: Json
      }
      public_feed: { Args: { p_query: Json }; Returns: Json }
      public_find_wines: { Args: { p_query: Json }; Returns: Json }
      public_lessons: { Args: { p_query: Json }; Returns: Json }
      public_member_profile: { Args: { p_member_id: string }; Returns: Json }
      public_post: { Args: { p_post_id: string }; Returns: Json }
      public_producers: { Args: { p_query: Json }; Returns: Json }
      public_read_media: { Args: { p_media_id: string }; Returns: boolean }
      public_wine_choices: { Args: { p_country: string }; Returns: Json }
      public_wine_entry: {
        Args: { p_catalog: string; p_entry_id: string }
        Returns: Json
      }
      public_wine_page: {
        Args: { p_edition_id: string; p_wine_id: string }
        Returns: Json
      }
      public_wine_reviews: { Args: { p_query: Json }; Returns: Json }
      public_wine_story: {
        Args: { p_after: string; p_edition_id: string; p_wine_id: string }
        Returns: Json
      }
      read_bottle_to_list: { Args: { p_bottle: string }; Returns: Json }
      read_case: {
        Args: { p_after: string; p_item: string; p_kind: string }
        Returns: Json
      }
      read_case_desk: {
        Args: { p_after: string; p_state: string }
        Returns: Json
      }
      read_chat: {
        Args: { p_before: string; p_chat_id: string }
        Returns: Json
      }
      read_chat_with: { Args: { p_member_id: string }; Returns: Json }
      read_chat_with_page: { Args: { p_page_id: string }; Returns: Json }
      read_club_events: { Args: { p_query: Json }; Returns: Json }
      read_clubs: { Args: { p_query: Json }; Returns: Json }
      read_comments: {
        Args: { p_after: string; p_post_id: string }
        Returns: Json
      }
      read_enquiries: {
        Args: { p_after: string; p_listing: string; p_side: string }
        Returns: Json
      }
      read_enquiry: { Args: { p_enquiry: string }; Returns: Json }
      read_feed: { Args: { p_query: Json }; Returns: Json }
      read_feed_records: { Args: { p_after?: string }; Returns: Json }
      read_held_members: {
        Args: { p_after: string; p_view: string }
        Returns: Json
      }
      read_inbox_counts: { Args: never; Returns: Json }
      read_inbox_notices: { Args: { p_after: string }; Returns: Json }
      read_lessons: { Args: { p_query: Json }; Returns: Json }
      read_listing: { Args: { p_listing: string }; Returns: Json }
      read_listings: {
        Args: { p_after: string; p_seller: string; p_wine: string }
        Returns: Json
      }
      read_media: { Args: { p_media_id: string }; Returns: boolean }
      read_member_contact: { Args: { p_member_id: string }; Returns: Json }
      read_member_profile: { Args: { p_member_id: string }; Returns: Json }
      read_member_records: { Args: never; Returns: Json }
      read_my_bottle_records: { Args: { p_after?: string }; Returns: Json }
      read_my_bottles_of_wine: {
        Args: { p_after?: string; p_edition_id?: string; p_wine_id: string }
        Returns: Json
      }
      read_my_chats: { Args: { p_after: string }; Returns: Json }
      read_my_follows: {
        Args: { p_after: string; p_view: string }
        Returns: Json
      }
      read_my_gone_bottles: { Args: { p_after?: string }; Returns: Json }
      read_my_lessons: { Args: { p_query: Json }; Returns: Json }
      read_my_listings: { Args: { p_after: string }; Returns: Json }
      read_my_media: { Args: { p_after: string }; Returns: Json }
      read_my_membership: { Args: never; Returns: Json }
      read_my_messages: { Args: { p_after: string }; Returns: Json }
      read_my_notices: { Args: { p_after: string }; Returns: Json }
      read_my_reports: { Args: { p_after: string }; Returns: Json }
      read_my_requests: { Args: { p_after: string }; Returns: Json }
      read_my_standing: { Args: never; Returns: Json }
      read_my_wines: { Args: { p_query: Json }; Returns: Json }
      read_page_chats: {
        Args: { p_after: string; p_page_id: string }
        Returns: Json
      }
      read_person_comments: {
        Args: { p_after?: string; p_member_id: string }
        Returns: Json
      }
      read_personal_bottle_history: {
        Args: { p_after?: string; p_bottle_id: string }
        Returns: Json
      }
      read_post: { Args: { p_post_id: string }; Returns: Json }
      read_producers: { Args: { p_query: Json }; Returns: Json }
      read_received_messages: { Args: { p_after: string }; Returns: Json }
      read_room: { Args: { p_club_id: string }; Returns: Json }
      read_storage: {
        Args: { p_query: Json; p_tenant_id: string }
        Returns: Json
      }
      read_watched_wines: { Args: never; Returns: Json }
      read_wine_merges: { Args: { p_cursor: string }; Returns: Json }
      read_wine_review_records: { Args: { p_after?: string }; Returns: Json }
      read_wine_reviews: { Args: { p_query: Json }; Returns: Json }
      read_wine_story: {
        Args: {
          p_after: string
          p_edition_id: string
          p_only: string
          p_wine_id: string
        }
        Returns: Json
      }
      reclaim_stuck_invoice_extract_jobs: {
        Args: { p_stuck_after_seconds: number }
        Returns: {
          attempt_count: number
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          created_by: string | null
          error_code: string | null
          error_message: string | null
          finished_at: string | null
          id: string
          idempotency_key: string | null
          job_type: string
          max_attempts: number
          metadata: Json
          restaurant_id: string
          result: Json
          run_after: string
          started_at: string | null
          status: string
          subject_id: string | null
          subject_table: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "background_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      reconcile_open_bottle: {
        Args: { p_new_remaining_ml: number; p_note?: string; p_wine_id: string }
        Returns: {
          closed_at: string | null
          id: string
          opened_at: string
          opened_by: string | null
          preservation_method: string
          remaining_ml: number
          restaurant_id: string
          source_inventory_item_id: string | null
          wine_id: string
        }
        SetofOptions: {
          from: "*"
          to: "open_bottles"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reconcile_open_bottles_batch: {
        Args: { p_entries: Json }
        Returns: number
      }
      record_bottle_claim: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      record_pour: {
        Args: {
          p_kind?: string
          p_ml: number
          p_note?: string
          p_wine_id: string
        }
        Returns: {
          closed_at: string | null
          id: string
          opened_at: string
          opened_by: string | null
          preservation_method: string
          remaining_ml: number
          restaurant_id: string
          source_inventory_item_id: string | null
          wine_id: string
        }
        SetofOptions: {
          from: "*"
          to: "open_bottles"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      remove_follower: {
        Args: { p_member_id: string; p_operation_key: string }
        Returns: Json
      }
      reorder_wine_list_items: {
        Args: { p_ordered_ids: string[] }
        Returns: undefined
      }
      report_content: {
        Args: {
          p_item: string
          p_kind: string
          p_note: string
          p_operation_key: string
          p_reason: string
        }
        Returns: Json
      }
      resolve_wine_variants_bulk: {
        Args: { p_restaurant_id: string; p_variants: Json }
        Returns: {
          canonical_created: boolean
          canonical_match_method: string
          canonical_wine_id: string
          idx: number
          variant_created: boolean
          wine_variant_id: string
        }[]
      }
      revert_import_batch: { Args: { p_batch_id: string }; Returns: number }
      revert_import_session: { Args: { p_session_id: string }; Returns: Json }
      run_storage_command: {
        Args: { p_command: Json; p_operation_key: string; p_tenant_id: string }
        Returns: Json
      }
      save_lesson_progress: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      save_listing: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      save_member_profile: {
        Args: {
          p_audience: string
          p_display_name: string
          p_expected_version: number
          p_operation_key: string
        }
        Returns: Json
      }
      search_wines_fuzzy: {
        Args: {
          p_limit?: number
          p_query: string
          p_restaurant_id: string
          p_threshold?: number
        }
        Returns: {
          score: number
          wine_id: string
        }[]
      }
      seed_reason_codes: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      send_enquiry: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      send_message: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      set_member_consent: {
        Args: {
          p_agreed: boolean
          p_consent_version: string
          p_operation_key: string
        }
        Returns: Json
      }
      set_member_contact: {
        Args: { p_kind: string; p_member_id: string; p_operation_key: string }
        Returns: Json
      }
      set_wine_availability: {
        Args: { p_direction: string; p_note: string; p_wine_id: string }
        Returns: {
          created_at: string
          delta: number | null
          direction: string
          id: string
          note: string | null
          restaurant_id: string
          user_id: string | null
          wine_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "availability_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      set_wine_watch: {
        Args: { p_kind: string; p_operation_key: string; p_wine_id: string }
        Returns: Json
      }
      settle_offer: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      show_limit: { Args: never; Returns: number }
      show_trgm: { Args: { "": string }; Returns: string[] }
      snooze_drink_window_alert: {
        Args: { p_days?: number; p_wine_id: string }
        Returns: string
      }
      start_label_reading: { Args: never; Returns: undefined }
      start_media_upload: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      suggest_wine_merge: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      take_out_personal_bottle: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      unaccent: { Args: { "": string }; Returns: string }
      undo_last_pour: {
        Args: { p_wine_id: string }
        Returns: {
          closed_at: string | null
          id: string
          opened_at: string
          opened_by: string | null
          preservation_method: string
          remaining_ml: number
          restaurant_id: string
          source_inventory_item_id: string | null
          wine_id: string
        }
        SetofOptions: {
          from: "*"
          to: "open_bottles"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      unfollow_member: {
        Args: { p_member_id: string; p_operation_key: string }
        Returns: Json
      }
      unlink_own_wine: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      wine_published_list_slugs: {
        Args: { p_restaurant_id: string; p_wine_id: string }
        Returns: {
          slug: string
        }[]
      }
      write_club: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      write_club_event: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      write_lesson: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      write_producer: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      write_wine_price: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      write_wine_review: {
        Args: { p_command: Json; p_operation_key: string }
        Returns: Json
      }
      xwines_search: {
        Args: { p_limit?: number; p_query: string }
        Returns: {
          country: string
          image_kind: string
          image_url: string
          name: string
          region_name: string
          score: number
          type: string
          wine_id: number
          winery_name: string
        }[]
      }
    }
    Enums: {
      added_via: "manual" | "invoice_scan" | "bottle_scan"
      membership_role: "owner" | "manager" | "staff"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      added_via: ["manual", "invoice_scan", "bottle_scan"],
      membership_role: ["owner", "manager", "staff"],
    },
  },
} as const
