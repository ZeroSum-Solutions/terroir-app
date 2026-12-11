"""Source pins for the accepted PG17 column transition rules. No IO."""
MIGRATIONS = {
    'supabase/migrations/0151_pilot_scope_identity.sql': '87802bd1f62caf95004c94ff12593e7f1164585f8c62713b21e5a51f4153f2d7',
    'supabase/migrations/0152_scope_foundation.sql': '784dff70054e04379a80c97ad945ec4dce66ebe8cc392750c2e0415e6c851771',
    'supabase/migrations/down/0152_scope_foundation.down.sql': 'bfdd473847c85f587d6d869ca0b693d293775b5bbb66907d51af591717c4aa68',
    'supabase/migrations/0153_stock_ledger.sql': '2271608c672e8bed8e7d527f1a2351944a5d5cf3662bdafea1182afec4f8b242',
    'supabase/migrations/down/0153_stock_ledger.down.sql': 'fc6a1eeff02649f26fe41f4255befddb3a7716617cdfce7e81a30a1a9759880b',
    'supabase/migrations/0154_physical_stock_foundation.sql': 'c2068d67a90d534c13758d9bf382760a95f879e0fb9b7b9084fd967ffbff6eee',
    'supabase/migrations/down/0154_physical_stock_foundation.down.sql': '8273f32b955f29f6f68681b59d8ed0aad37775c4009dbbff98d12b8097dcf6fc',
    'supabase/migrations/0157_personal_collection.sql': 'dc370acc6787bc2115f2b8fde6c353a09ba5686fa8ed7ce04bbd1f82921a9f32',
    'supabase/migrations/down/0157_personal_collection.down.sql': 'f7b63a64ed4671fa129eb3936306c29db239a86c89d13d0385081277167208cc',
    'supabase/migrations/0167_venue_sealed_placement.sql': 'ac417cd4b80497717a3c269ae113362ba649d1a05fbdbf8fbf610d6eeccdb892',
    'supabase/migrations/down/0167_venue_sealed_placement.down.sql': '974f2284a3aa91fda03fbcad4a91d8bc9fa0291b2329b221376450ea84c49800',
}
SOURCE_FILES = ('scripts/local/next-ten/witness_layout_sources.py',)
