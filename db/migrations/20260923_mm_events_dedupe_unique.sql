-- ============================================================
-- MIGRAZIONE 2026-09-23: DEDUPLICAZIONE DEFINITIVA EVENTI
-- Descrizione:
--   1. Backup tabella mm_events PRIMA di qualsiasi modifica
--   2. Cancellazione RIGHE DUPLICATE (stesso musicista, data, titolo, tipo)
--   3. Aggiunta UNIQUE INDEX per UPSERT funzionante (source_id)
--   4. Aggiunta UNIQUE INDEX NATURALE (blocco dup lato server per sempre)
-- ============================================================

BEGIN;

-- ----------------------------------------------------------------
-- 1. BACKUP COMPLETO TABELLA (non distruttivo, per rollback manuale)
-- ----------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'mm_events_backup_pre_dedup_20260923'
  ) THEN
    CREATE TABLE public.mm_events_backup_pre_dedup_20260923 AS
    SELECT * FROM public.mm_events;
    RAISE NOTICE '[DEDUP] ✅ Backup completato: mm_events_backup_pre_dedup_20260923';
  ELSE
    RAISE NOTICE '[DEDUP] ⚠️ Backup già esistente — skip.';
  END IF;
END $$;

-- ----------------------------------------------------------------
-- 2. DELETE RIGHE DUPLICATE (stesso musician_id + data + titolo + tipo)
--    Regola vittoria: TENIAMO la riga con created_at PIÙ RECENTE
--    (in alternativa: source_id presente / googleEventId / update più nuovo)
-- ----------------------------------------------------------------
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY musician_id, date, title, type
      ORDER BY
        CASE WHEN source_id IS NOT NULL AND source_id <> '' THEN 0 ELSE 1 END,
        created_at DESC,
        id
    ) AS rn
  FROM public.mm_events
)
DELETE FROM public.mm_events
WHERE id IN (SELECT id FROM ranked WHERE rn > 1);

-- Log di quanti duplicati abbiamo rimosso
DO $$
DECLARE
  backup_count  INTEGER;
  current_count INTEGER;
BEGIN
  SELECT count(*) INTO backup_count  FROM public.mm_events_backup_pre_dedup_20260923;
  SELECT count(*) INTO current_count FROM public.mm_events;
  RAISE NOTICE '[DEDUP] ✅ Cancellate % righe duplicate: % → % righe.',
    (backup_count - current_count), backup_count, current_count;
END $$;

-- ----------------------------------------------------------------
-- 3. UNIQUE INDEX su (musician_id, source_id)
--    → Rende FUNZIONANTE l'upsert Angular con onConflict: 'musician_id,source_id'
--      (FINO AD ORA NON FUNZIONAVA — l'upsert creava sempre NUOVE righe!)
-- ----------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS mm_events_musician_source_unique
  ON public.mm_events (musician_id, source_id);

-- ----------------------------------------------------------------
-- 4. UNIQUE INDEX NATURALE su (musician_id, date, title, type)
--    → GARANZIA a vita che NESSUN EVENTO UGUALE posso essere inserito
--      Blocca qualsiasi sorgente di dup prima di arrivare al DB.
-- ----------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS mm_events_musician_date_title_type_unique
  ON public.mm_events (musician_id, date, title, type);

COMMIT;

-- ============================================================
-- POST-CHECK (solo informative, fuori transazione)
-- ============================================================
-- Dopo migrazione esegui per verificare:
--   SELECT count(*) FROM mm_events;
--   SELECT
--       musician_id, date, title, type, count(*) AS cnt
--   FROM mm_events
--   GROUP BY musician_id, date, title, type
--   HAVING count(*) > 1;
-- Dovrebbe tornare 0 righe = nessun dup residuo.
