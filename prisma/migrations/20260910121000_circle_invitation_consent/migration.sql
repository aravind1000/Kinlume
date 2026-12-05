-- A pending invitation requires recipient consent; an unmarked pending row is a join request.
ALTER TABLE "CircleMember" ADD COLUMN "invitedAt" TIMESTAMP(3);
