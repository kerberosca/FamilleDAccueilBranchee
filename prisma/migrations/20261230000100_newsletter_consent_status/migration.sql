-- Conserver les transmissions historiques et reconnaître les inscriptions gérées par FAB.
ALTER TABLE "NewsletterConsent"
  DROP CONSTRAINT "NewsletterConsent_status_check",
  ADD CONSTRAINT "NewsletterConsent_status_check"
  CHECK ("status" IN ('PENDING', 'SYNCED', 'FAILED', 'REGISTERED', 'IMPORTED'));
