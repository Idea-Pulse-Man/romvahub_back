-- English for text an AI wrote in another script (Find people's Chinese names, titles, companies), 2026-12-07.
CREATE TABLE "text_translations" (
    "id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "english" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "text_translations_pkey" PRIMARY KEY ("id")
);
