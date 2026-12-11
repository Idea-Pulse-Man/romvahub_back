-- 2026-12-10: Upwork → Person cards. A user's own cards (a LinkedIn alone is enough), and the contact
-- info found for them (upwork/person-cards.ts).
CREATE TABLE "upwork_person_cards" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "title" TEXT,
    "company" TEXT,
    "website" TEXT,
    "city" TEXT,
    "country" TEXT,
    "linkedin" TEXT,
    "notes" TEXT,
    "contact" JSONB,
    "contactStatus" TEXT,
    "contactMessage" TEXT,
    "contactAt" TIMESTAMP(3),
    "contactBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upwork_person_cards_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "upwork_person_cards_userId_createdAt_idx" ON "upwork_person_cards"("userId", "createdAt" DESC);

ALTER TABLE "upwork_person_cards" ADD CONSTRAINT "upwork_person_cards_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
