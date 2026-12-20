/* =====================================================================
   config.js
   Public settings shared by the storefront and the dashboard.

   Structure
     1. Supabase project
     2. Libraries and storage names

   The anon key is safe to publish. What visitors can read or change is
   controlled by the row-level security rules in supabase/schema.sql.
   Never put the service role key in this file.
   ===================================================================== */
window.ASAEG_CONFIG = Object.freeze({
  // 1. Supabase project
  supabaseUrl: 'https://lupfoaoqditaxjyquwiu.supabase.co',
  supabaseAnonKey: 'sb_publishable_F6uJk2oCMz20qLyv50gYPg_qHjUovJi',

  // 2. Libraries and storage names
  supabaseCdn: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
  productImageBucket: 'product-images'
});
