-- Semantic LLM goal-match verdict persisted alongside each analysis so
-- auto-send never relies on deterministic keyword or heuristic gates.

ALTER TABLE engine.lead_analysis
  ADD COLUMN IF NOT EXISTS goal_match INTEGER;
ALTER TABLE engine.lead_analysis
  ADD COLUMN IF NOT EXISTS goal_match_reason TEXT;
ALTER TABLE engine.lead_analysis
  ADD COLUMN IF NOT EXISTS goal_text TEXT;

ALTER TABLE public.lead_analysis
  ADD COLUMN IF NOT EXISTS goal_match BOOLEAN;
ALTER TABLE public.lead_analysis
  ADD COLUMN IF NOT EXISTS goal_match_reason TEXT;
ALTER TABLE public.lead_analysis
  ADD COLUMN IF NOT EXISTS goal_text TEXT;
