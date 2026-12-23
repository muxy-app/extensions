; Added after the grammar's own query, where the last capture of a name wins.

; `value.method()` is a call, not a property.
(call_expr function: (member_expr property: (_) @function.call))
(generic_call_expr function: (member_expr property: (_) @function.call))

; `fn Owner.name()`: the owner is a type.
(fn_item
  [(identifier) (raw_identifier)] @type
  . "."
  . [(identifier) (raw_identifier)] @function)

; Names of declared types, and the services and failures a function lists.
(struct_item name: (identifier) @type)
(enum_item name: (identifier) @type)
(trait_item name: (identifier) @type)
(type_item name: (identifier) @type)
(service_item name: (identifier) @type)
(layer_item name: (identifier) @type)
(bundle_item name: (identifier) @type items: (brace_list (identifier) @type))
(needs_clause (brace_list (identifier) @type))
(fails_clause (brace_list (identifier) @type))
(fails_clause (path (path_segment (identifier) @type)))
