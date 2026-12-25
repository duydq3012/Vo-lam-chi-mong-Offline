-- Token of the transaction that last wrote the game state (server/src/database/mysql.cjs). After a
-- COMMIT whose reply was lost, the writer compares it with its own to tell its own commit from another
-- process's write.
ALTER TABLE game_state_meta ADD COLUMN writer CHAR(32) NULL;
