// Fill these in from Supabase: Project Settings -> API.
// The publishable (or anon) key is designed to be public; the database rules in supabase/schema.sql protect the data.
// Never put the service_role key here.
window.APP_CONFIG = {
  supabaseUrl: "https://ycdecacqvwkepmjzuqrl.supabase.co",
  supabaseAnonKey: "sb_publishable_jhBYoXE5d9V-YI8u6OZNjg_nEcqMbuv",
  clubName: "Fledbury CC",
  // Photo and video limits. These match the Supabase free plan: raise them if you upgrade.
  // mediaMaxMB must also be raised on the bucket (supabase/schema.sql) and in Storage settings.
  mediaMaxMB: 50,
  mediaTotalMB: 1024
};
