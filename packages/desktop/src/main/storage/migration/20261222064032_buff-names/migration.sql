-- Buff (#1178): namespaces were spelled by upstream (`opencode.global.dat`); the app now asks for
-- `buff.global.dat`. A row already under the new name wins; nothing is left under the old one.
UPDATE OR IGNORE `state` SET `name` = 'buff.' || substr(`name`, 10) WHERE `name` GLOB 'opencode.*';
--> statement-breakpoint
DELETE FROM `state` WHERE `name` GLOB 'opencode.*';
--> statement-breakpoint
UPDATE OR IGNORE `document` SET `key` = 'buff.' || substr(`key`, 10) WHERE `key` GLOB 'opencode.*';
--> statement-breakpoint
DELETE FROM `document` WHERE `key` GLOB 'opencode.*';
