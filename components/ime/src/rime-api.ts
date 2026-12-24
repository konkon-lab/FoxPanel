// 由 scripts/gen-rime.ts 从 librime 1.17.0 的 rime_api.h 和 rime_levers_api.h 生成，请勿手动修改。

export const RIME_API_METHODS = [
  'setup', 'set_notification_handler', 'initialize', 'finalize',
  'start_maintenance', 'is_maintenance_mode', 'join_maintenance_thread', 'deployer_initialize',
  'prebuild', 'deploy', 'deploy_schema', 'deploy_config_file',
  'sync_user_data', 'create_session', 'find_session', 'destroy_session',
  'cleanup_stale_sessions', 'cleanup_all_sessions', 'process_key', 'commit_composition',
  'clear_composition', 'get_commit', 'free_commit', 'get_context',
  'free_context', 'get_status', 'free_status', 'set_option',
  'get_option', 'set_property', 'get_property', 'get_schema_list',
  'free_schema_list', 'get_current_schema', 'select_schema', 'schema_open',
  'config_open', 'config_close', 'config_get_bool', 'config_get_int',
  'config_get_double', 'config_get_string', 'config_get_cstring', 'config_update_signature',
  'config_begin_map', 'config_next', 'config_end', 'simulate_key_sequence',
  'register_module', 'find_module', 'run_task', 'get_shared_data_dir',
  'get_user_data_dir', 'get_sync_dir', 'get_user_id', 'get_user_data_sync_dir',
  'config_init', 'config_load_string', 'config_set_bool', 'config_set_int',
  'config_set_double', 'config_set_string', 'config_get_item', 'config_set_item',
  'config_clear', 'config_create_list', 'config_create_map', 'config_list_size',
  'config_begin_list', 'get_input', 'get_caret_pos', 'select_candidate',
  'get_version', 'set_caret_pos', 'select_candidate_on_current_page', 'candidate_list_begin',
  'candidate_list_next', 'candidate_list_end', 'user_config_open', 'candidate_list_from_index',
  'get_prebuilt_data_dir', 'get_staging_dir', 'commit_proto', 'context_proto',
  'status_proto', 'get_state_label', 'delete_candidate', 'delete_candidate_on_current_page',
  'get_state_label_abbreviated', 'set_input', 'get_shared_data_dir_s', 'get_user_data_dir_s',
  'get_prebuilt_data_dir_s', 'get_staging_dir_s', 'get_sync_dir_s', 'highlight_candidate',
  'highlight_candidate_on_current_page', 'change_page',
] as const;
export const RIME_LEVERS_API_METHODS = [
  'custom_settings_init', 'custom_settings_destroy', 'load_settings', 'save_settings',
  'customize_bool', 'customize_int', 'customize_double', 'customize_string',
  'is_first_run', 'settings_is_modified', 'settings_get_config', 'switcher_settings_init',
  'get_available_schema_list', 'get_selected_schema_list', 'schema_list_destroy', 'get_schema_id',
  'get_schema_name', 'get_schema_version', 'get_schema_author', 'get_schema_description',
  'get_schema_file_path', 'select_schemas', 'get_hotkeys', 'set_hotkeys',
  'user_dict_iterator_init', 'user_dict_iterator_destroy', 'next_user_dict', 'backup_user_dict',
  'restore_user_dict', 'export_user_dict', 'import_user_dict', 'customize_item',
] as const;
export const RIME_MODULE_FIELDS = [
  'data_size', 'module_name', 'initialize', 'finalize',
  'get_api',
] as const;
