-- The e2e tests get their own database so they never truncate your seeded million rows.
CREATE DATABASE orders_test OWNER orders;
