/// The enum public.event_state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, postgres_types::ToSql, postgres_types::FromSql)]
#[postgres(name = "event_state")]
pub enum EventState {
    #[postgres(name = "ready")]
    Ready,
    #[postgres(name = "in-progress")]
    InProgress,
    #[postgres(name = "done")]
    Done,
}

/// The composite type public.event_metadata.
#[derive(Debug, Clone, PartialEq)]
pub struct EventMetadata {
    pub source: Option<String>,
    pub confidence: Option<super::pgsid::Numeric>,
}

impl<'a> postgres_types::FromSql<'a> for EventMetadata {
    fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<EventMetadata, Box<dyn std::error::Error + Sync + Send>> {
        let mut source: Option<String> = None;
        let mut confidence: Option<super::pgsid::Numeric> = None;
        for (field, raw_field) in super::pgsid::composite_fields(ty, raw)? {
            match field.name() {
                "source" => source = <Option<String> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                "confidence" => confidence = <Option<super::pgsid::Numeric> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                other => return Err(format!("unexpected composite field {other} in public.event_metadata").into()),
            };
        }
        Ok(Self {
            source,
            confidence,
        })
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        if ty.name() == "event_metadata" && ty.schema() == "public" {
            match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields.len() == 2 && fields.iter().all(|field| match field.name() {
                    "source" => <Option<String> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                    "confidence" => <Option<super::pgsid::Numeric> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                    _ => false,
                }),
                _ => false,
            }
        } else {
            false
        }
    }
}

impl postgres_types::ToSql for EventMetadata {
    fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
        let fields = match ty.kind() {
            postgres_types::Kind::Composite(fields) => fields,
            _ => return Err(format!("expected composite type, got {ty}").into()),
        };
        out.extend_from_slice(&(fields.len() as i32).to_be_bytes());
        for field in fields {
            match field.name() {
                "source" => super::pgsid::write_composite_field(&self.source, field.type_(), out)?,
                "confidence" => super::pgsid::write_composite_field(&self.confidence, field.type_(), out)?,
                other => return Err(format!("unexpected composite field {other} in public.event_metadata").into()),
            };
        }
        Ok(postgres_types::IsNull::No)
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        if ty.name() == "event_metadata" && ty.schema() == "public" {
            match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields.len() == 2 && fields.iter().all(|field| match field.name() {
                    "source" => <Option<String> as postgres_types::ToSql>::accepts(field.type_()),
                    "confidence" => <Option<super::pgsid::Numeric> as postgres_types::ToSql>::accepts(field.type_()),
                    _ => false,
                }),
                _ => false,
            }
        } else {
            false
        }
    }

    postgres_types::to_sql_checked!();
}

/// The domain public.default_event_id.
#[derive(Debug, Clone, PartialEq)]
pub struct DefaultEventId(pub EventId);

impl<'a> postgres_types::FromSql<'a> for DefaultEventId {
    fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<DefaultEventId, Box<dyn std::error::Error + Sync + Send>> {
        Ok(DefaultEventId(<EventId as postgres_types::FromSql<'a>>::from_sql(super::pgsid::domain_base(ty), raw)?))
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "default_event_id" && ty.schema() == "public") || <EventId as postgres_types::FromSql<'a>>::accepts(super::pgsid::domain_base(ty))
    }
}

impl postgres_types::ToSql for DefaultEventId {
    fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
        <EventId as postgres_types::ToSql>::to_sql(&self.0, super::pgsid::domain_base(ty), out)
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "default_event_id" && ty.schema() == "public") || <EventId as postgres_types::ToSql>::accepts(super::pgsid::domain_base(ty))
    }

    postgres_types::to_sql_checked!();
}

impl DefaultEventId {
    pub(crate) fn decide_checks(value: super::pgsid::CheckValue<&Self>) -> Vec<super::pgsid::evaluator::checks::Decided> {
        super::pgsid::evaluator::checks::domain_order(0, vec!(super::pgsid::evaluator::checks::not_null("public.default_event_id", "NOT NULL", "value", "domain default_event_id does not allow null values", &value, false), super::pgsid::evaluator::checks::evaluation("public.event_id", "event_id_check", {
            let input_value = super::pgsid::evaluator::checks::read(&value, super::pgsid::evaluator::checkruntime::Int8Value::Unknown, super::pgsid::evaluator::checkruntime::Int8Value::Null, |value| super::pgsid::evaluator::checks::int8(&value.0.0));
            let reads = [super::pgsid::evaluator::checks::supplied(&value, "value", match &input_value {
                super::pgsid::evaluator::checkruntime::Int8Value::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::Int8Value::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::Int8Value::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            })];
            super::pgsid::evaluator::checks::decide(&reads, "", move || super::pgsid::evaluator::checks::evaluate_check_public_domain_default_event_id_from_public_event_id_event_id_check_h7azw(input_value))
        })))
    }

    pub(crate) fn check_constraints(value: super::pgsid::CheckValue<&Self>) -> Vec<super::pgsid::CheckEvaluation> {
        super::pgsid::evaluator::checks::reported(Self::decide_checks(value))
    }

    /// Evaluates the CHECKs of public.default_event_id on a value, which may be NULL or omitted.
    pub fn check_value(value: super::pgsid::CheckValue<&Self>) -> Vec<super::pgsid::CheckEvaluation> {
        super::pgsid::evaluator::checks::checks_alone(Self::check_constraints(value))
    }

    /// Evaluates the CHECKs of public.default_event_id on the value.
    pub fn evaluate_checks(&self) -> Vec<super::pgsid::CheckEvaluation> {
        Self::check_value(super::pgsid::CheckValue::Value(self))
    }

    /// The first CHECK of the domain the value fails, as the server would report it.
    pub fn validate_checks(&self) -> Result<(), super::pgsid::CheckError> {
        super::pgsid::validate_domain_checks("default_event_id", self.evaluate_checks())
    }
}

/// The domain public.event_id.
#[derive(Debug, Clone, PartialEq)]
pub struct EventId(pub i64);

impl<'a> postgres_types::FromSql<'a> for EventId {
    fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<EventId, Box<dyn std::error::Error + Sync + Send>> {
        Ok(EventId(<i64 as postgres_types::FromSql<'a>>::from_sql(super::pgsid::domain_base(ty), raw)?))
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "event_id" && ty.schema() == "public") || <i64 as postgres_types::FromSql<'a>>::accepts(super::pgsid::domain_base(ty))
    }
}

impl postgres_types::ToSql for EventId {
    fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
        <i64 as postgres_types::ToSql>::to_sql(&self.0, super::pgsid::domain_base(ty), out)
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "event_id" && ty.schema() == "public") || <i64 as postgres_types::ToSql>::accepts(super::pgsid::domain_base(ty))
    }

    postgres_types::to_sql_checked!();
}

impl EventId {
    pub(crate) fn decide_checks(value: super::pgsid::CheckValue<&Self>) -> Vec<super::pgsid::evaluator::checks::Decided> {
        super::pgsid::evaluator::checks::domain_order(0, vec!(super::pgsid::evaluator::checks::not_null("public.event_id", "NOT NULL", "value", "domain event_id does not allow null values", &value, false), super::pgsid::evaluator::checks::evaluation("public.event_id", "event_id_check", {
            let input_value = super::pgsid::evaluator::checks::read(&value, super::pgsid::evaluator::checkruntime::Int8Value::Unknown, super::pgsid::evaluator::checkruntime::Int8Value::Null, |value| super::pgsid::evaluator::checks::int8(&value.0));
            let reads = [super::pgsid::evaluator::checks::supplied(&value, "value", match &input_value {
                super::pgsid::evaluator::checkruntime::Int8Value::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::Int8Value::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::Int8Value::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            })];
            super::pgsid::evaluator::checks::decide(&reads, "", move || super::pgsid::evaluator::checks::evaluate_check_public_domain_event_id_event_id_check_hcydw(input_value))
        })))
    }

    pub(crate) fn check_constraints(value: super::pgsid::CheckValue<&Self>) -> Vec<super::pgsid::CheckEvaluation> {
        super::pgsid::evaluator::checks::reported(Self::decide_checks(value))
    }

    /// Evaluates the CHECKs of public.event_id on a value, which may be NULL or omitted.
    pub fn check_value(value: super::pgsid::CheckValue<&Self>) -> Vec<super::pgsid::CheckEvaluation> {
        super::pgsid::evaluator::checks::checks_alone(Self::check_constraints(value))
    }

    /// Evaluates the CHECKs of public.event_id on the value.
    pub fn evaluate_checks(&self) -> Vec<super::pgsid::CheckEvaluation> {
        Self::check_value(super::pgsid::CheckValue::Value(self))
    }

    /// The first CHECK of the domain the value fails, as the server would report it.
    pub fn validate_checks(&self) -> Result<(), super::pgsid::CheckError> {
        super::pgsid::validate_domain_checks("event_id", self.evaluate_checks())
    }
}

/// A row of public.accounts.
#[derive(Debug, Clone, PartialEq)]
pub struct Accounts {
    pub id: i64,
    pub display_name: String,
}

impl Accounts {
    /// Reads a row holding these columns, by name.
    pub fn from_row(row: &tokio_postgres::Row) -> Result<Self, tokio_postgres::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            display_name: row.try_get("display_name")?,
        })
    }
}

/// A row of public.events.
#[derive(Debug, Clone, PartialEq)]
pub struct Events {
    pub id: EventId,
    pub default_id: Option<DefaultEventId>,
    pub account_id: Option<i64>,
    pub state: EventState,
    pub states: Option<Vec<Option<EventState>>>,
    pub payload: super::pgsid::Json,
    pub audit: Option<super::pgsid::Json>,
    pub metadata: Option<EventMetadata>,
    pub note: Option<String>,
    pub created_at: super::pgsid::Timestamptz,
}

impl Events {
    /// Reads a row holding these columns, by name.
    pub fn from_row(row: &tokio_postgres::Row) -> Result<Self, tokio_postgres::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            default_id: row.try_get("default_id")?,
            account_id: row.try_get("account_id")?,
            state: row.try_get("state")?,
            states: row.try_get("states")?,
            payload: row.try_get("payload")?,
            audit: row.try_get("audit")?,
            metadata: row.try_get("metadata")?,
            note: row.try_get("note")?,
            created_at: row.try_get("created_at")?,
        })
    }
}

/// The columns of public.events, each omitted until given.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct EventsCheckInput {
    pub id: super::pgsid::CheckValue<EventId>,
    pub default_id: super::pgsid::CheckValue<DefaultEventId>,
    pub account_id: super::pgsid::CheckValue<i64>,
    pub state: super::pgsid::CheckValue<EventState>,
    pub states: super::pgsid::CheckValue<Vec<Option<EventState>>>,
    pub payload: super::pgsid::CheckValue<super::pgsid::Json>,
    pub audit: super::pgsid::CheckValue<super::pgsid::Json>,
    pub metadata: super::pgsid::CheckValue<EventMetadata>,
    pub note: super::pgsid::CheckValue<String>,
    pub created_at: super::pgsid::CheckValue<super::pgsid::Timestamptz>,
}

impl EventsCheckInput {
    /// Evaluates the CHECKs of public.events, and those of its columns' domains, on the columns given, in the order the server meets them.
    pub fn evaluate(&self) -> Vec<super::pgsid::CheckEvaluation> {
        super::pgsid::evaluator::checks::checks_alone(super::pgsid::evaluator::checks::row_evaluations(&["id", "default_id", "account_id", "state", "states", "payload", "audit", "metadata", "note", "created_at"], self.domain_checks(None), self.row(None, &[])))
    }

    fn domain_checks(&self, _filled: Option<&[&str]>) -> Vec<(&'static str, &'static str, Vec<super::pgsid::CheckEvaluation>)> {
        vec!(("id", "event_id", EventId::check_constraints(self.id.as_ref())), ("default_id", "default_event_id", DefaultEventId::check_constraints(self.default_id.as_ref())))
    }

    fn row(&self, filled: Option<&[&str]>, _kept: &[&str]) -> super::pgsid::evaluator::checks::Routed {
        super::pgsid::evaluator::checks::unread_merge(vec!(super::pgsid::evaluator::checks::unread_read(&self.states, "public.events", "states", || {
            let value = super::pgsid::evaluator::checks::read(&self.states, Ok(super::pgsid::evaluator::checkruntime::ArrayValue::Unknown), Ok(super::pgsid::evaluator::checkruntime::ArrayValue::Null), |value| super::pgsid::evaluator::checks::part_3(&value));
            super::pgsid::evaluator::checks::container_fault(&value, |value| match value {
                super::pgsid::evaluator::checkruntime::ArrayValue::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::ArrayValue::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::ArrayValue::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            })
        }), super::pgsid::evaluator::checks::unread_read(&self.payload, "public.events", "payload", || {
            let value = super::pgsid::evaluator::checks::read(&self.payload, super::pgsid::evaluator::checkruntime::JsonbValue::Unknown, super::pgsid::evaluator::checkruntime::JsonbValue::Null, |value| super::pgsid::evaluator::checkruntime::jsonb_from_text_context(super::pgsid::evaluator::checks::text(&value.text(), false), false));
            match &value {
                super::pgsid::evaluator::checkruntime::JsonbValue::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::JsonbValue::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::JsonbValue::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            }
        }), super::pgsid::evaluator::checks::unread_read(&self.audit, "public.events", "audit", || {
            let value = super::pgsid::evaluator::checks::read(&self.audit, super::pgsid::evaluator::checkruntime::JsonbValue::Unknown, super::pgsid::evaluator::checkruntime::JsonbValue::Null, |value| super::pgsid::evaluator::checkruntime::jsonb_from_text_context(super::pgsid::evaluator::checks::text(&value.text(), false), false));
            match &value {
                super::pgsid::evaluator::checkruntime::JsonbValue::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::JsonbValue::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::JsonbValue::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            }
        }), super::pgsid::evaluator::checks::unread_read(&self.metadata, "public.events", "metadata", || {
            let value = super::pgsid::evaluator::checks::read(&self.metadata, Ok(super::pgsid::evaluator::checkruntime::CompositeValue::Unknown), Ok(super::pgsid::evaluator::checkruntime::CompositeValue::Null), |value| super::pgsid::evaluator::checks::part_6(&value));
            super::pgsid::evaluator::checks::container_fault(&value, |value| match value {
                super::pgsid::evaluator::checkruntime::CompositeValue::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::CompositeValue::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::CompositeValue::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            })
        }), super::pgsid::evaluator::checks::unread_read(&self.note, "public.events", "note", || {
            let value = super::pgsid::evaluator::checks::read(&self.note, super::pgsid::evaluator::checkruntime::TextValue::Unknown, super::pgsid::evaluator::checkruntime::TextValue::Null, |value| super::pgsid::evaluator::checks::text_value(&value, false));
            super::pgsid::evaluator::checks::text_fault(&value)
        }), super::pgsid::evaluator::checks::unread_read(&self.created_at, "public.events", "created_at", || {
            let value = super::pgsid::evaluator::checks::read(&self.created_at, super::pgsid::evaluator::checkruntime::TimestamptzValue::Unknown, super::pgsid::evaluator::checkruntime::TimestamptzValue::Null, |value| super::pgsid::evaluator::checks::timestamptz(&value));
            match &value {
                super::pgsid::evaluator::checkruntime::TimestamptzValue::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::TimestamptzValue::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::TimestamptzValue::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            }
        })).into_iter().flatten().collect(), super::pgsid::evaluator::checks::Routed::Checks(Some("events"), super::pgsid::evaluator::checks::reported(vec!(super::pgsid::evaluator::checks::not_null("public.events", "events_id_not_null", "id", "null value in column \"id\" of relation \"events\" violates not-null constraint", &self.id, super::pgsid::evaluator::checks::filled(filled, "id", false)), super::pgsid::evaluator::checks::not_null("public.events", "events_state_not_null", "state", "null value in column \"state\" of relation \"events\" violates not-null constraint", &self.state, super::pgsid::evaluator::checks::filled(filled, "state", true)), super::pgsid::evaluator::checks::not_null("public.events", "events_payload_not_null", "payload", "null value in column \"payload\" of relation \"events\" violates not-null constraint", &self.payload, super::pgsid::evaluator::checks::filled(filled, "payload", false)), super::pgsid::evaluator::checks::not_null("public.events", "events_created_at_not_null", "created_at", "null value in column \"created_at\" of relation \"events\" violates not-null constraint", &self.created_at, super::pgsid::evaluator::checks::filled(filled, "created_at", true))))))
    }

    /// The first constraint of the table the columns fail, as the server would report it.
    pub fn validate(&self) -> Result<(), super::pgsid::CheckError> {
        super::pgsid::evaluator::checks::validate_row(&["id", "default_id", "account_id", "state", "states", "payload", "audit", "metadata", "note", "created_at"], self.domain_checks(None), self.row(None, &[]))
    }

    /// As `validate`, for a row a statement writes, which leaves `filled` to the database that never fills them with NULL and keeps `kept` unchanged, and whether the row is decided.
    #[allow(dead_code)]
    pub(crate) fn validate_written(&self, filled: &[&str], kept: &[&str]) -> Result<bool, super::pgsid::CheckError> {
        super::pgsid::evaluator::checks::validate_written(&["id", "default_id", "account_id", "state", "states", "payload", "audit", "metadata", "note", "created_at"], self.domain_checks(Some(filled)), kept, self.row(Some(filled), kept))
    }
}

impl From<&Events> for EventsCheckInput {
    fn from(row: &Events) -> Self {
        Self {
            id: super::pgsid::CheckValue::Value(row.id.clone()),
            default_id: super::pgsid::CheckValue::from(row.default_id.clone()),
            account_id: super::pgsid::CheckValue::from(row.account_id.clone()),
            state: super::pgsid::CheckValue::Value(row.state.clone()),
            states: super::pgsid::CheckValue::from(row.states.clone()),
            payload: super::pgsid::CheckValue::Value(row.payload.clone()),
            audit: super::pgsid::CheckValue::from(row.audit.clone()),
            metadata: super::pgsid::CheckValue::from(row.metadata.clone()),
            note: super::pgsid::CheckValue::from(row.note.clone()),
            created_at: super::pgsid::CheckValue::Value(row.created_at.clone()),
        }
    }
}

pub mod row_types {
    /// The row type of public.accounts.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Accounts {
        pub id: Option<i64>,
        pub display_name: Option<String>,
    }

    impl<'a> postgres_types::FromSql<'a> for Accounts {
        fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<Accounts, Box<dyn std::error::Error + Sync + Send>> {
            let mut id: Option<i64> = None;
            let mut display_name: Option<String> = None;
            for (field, raw_field) in super::super::pgsid::composite_fields(ty, raw)? {
                match field.name() {
                    "id" => id = <Option<i64> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "display_name" => display_name = <Option<String> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    other => return Err(format!("unexpected composite field {other} in public.accounts").into()),
                };
            }
            Ok(Self {
                id,
                display_name,
            })
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "accounts" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 2 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<i64> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "display_name" => <Option<String> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }
    }

    impl postgres_types::ToSql for Accounts {
        fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
            let fields = match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields,
                _ => return Err(format!("expected composite type, got {ty}").into()),
            };
            out.extend_from_slice(&(fields.len() as i32).to_be_bytes());
            for field in fields {
                match field.name() {
                    "id" => super::super::pgsid::write_composite_field(&self.id, field.type_(), out)?,
                    "display_name" => super::super::pgsid::write_composite_field(&self.display_name, field.type_(), out)?,
                    other => return Err(format!("unexpected composite field {other} in public.accounts").into()),
                };
            }
            Ok(postgres_types::IsNull::No)
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "accounts" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 2 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<i64> as postgres_types::ToSql>::accepts(field.type_()),
                        "display_name" => <Option<String> as postgres_types::ToSql>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }

        postgres_types::to_sql_checked!();
    }

    /// The row type of public.events.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Events {
        pub id: Option<super::super::public::EventId>,
        pub default_id: Option<super::super::public::DefaultEventId>,
        pub account_id: Option<i64>,
        pub state: Option<super::super::public::EventState>,
        pub states: Option<Vec<Option<super::super::public::EventState>>>,
        pub payload: Option<super::super::pgsid::Json>,
        pub audit: Option<super::super::pgsid::Json>,
        pub metadata: Option<super::super::public::EventMetadata>,
        pub note: Option<String>,
        pub created_at: Option<super::super::pgsid::Timestamptz>,
    }

    impl<'a> postgres_types::FromSql<'a> for Events {
        fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<Events, Box<dyn std::error::Error + Sync + Send>> {
            let mut id: Option<super::super::public::EventId> = None;
            let mut default_id: Option<super::super::public::DefaultEventId> = None;
            let mut account_id: Option<i64> = None;
            let mut state: Option<super::super::public::EventState> = None;
            let mut states: Option<Vec<Option<super::super::public::EventState>>> = None;
            let mut payload: Option<super::super::pgsid::Json> = None;
            let mut audit: Option<super::super::pgsid::Json> = None;
            let mut metadata: Option<super::super::public::EventMetadata> = None;
            let mut note: Option<String> = None;
            let mut created_at: Option<super::super::pgsid::Timestamptz> = None;
            for (field, raw_field) in super::super::pgsid::composite_fields(ty, raw)? {
                match field.name() {
                    "id" => id = <Option<super::super::public::EventId> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "default_id" => default_id = <Option<super::super::public::DefaultEventId> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "account_id" => account_id = <Option<i64> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "state" => state = <Option<super::super::public::EventState> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "states" => states = <Option<Vec<Option<super::super::public::EventState>>> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "payload" => payload = <Option<super::super::pgsid::Json> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "audit" => audit = <Option<super::super::pgsid::Json> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "metadata" => metadata = <Option<super::super::public::EventMetadata> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "note" => note = <Option<String> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "created_at" => created_at = <Option<super::super::pgsid::Timestamptz> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    other => return Err(format!("unexpected composite field {other} in public.events").into()),
                };
            }
            Ok(Self {
                id,
                default_id,
                account_id,
                state,
                states,
                payload,
                audit,
                metadata,
                note,
                created_at,
            })
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "events" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 10 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::public::EventId> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "default_id" => <Option<super::super::public::DefaultEventId> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "account_id" => <Option<i64> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "state" => <Option<super::super::public::EventState> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "states" => <Option<Vec<Option<super::super::public::EventState>>> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "payload" => <Option<super::super::pgsid::Json> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "audit" => <Option<super::super::pgsid::Json> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "metadata" => <Option<super::super::public::EventMetadata> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "note" => <Option<String> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "created_at" => <Option<super::super::pgsid::Timestamptz> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }
    }

    impl postgres_types::ToSql for Events {
        fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
            let fields = match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields,
                _ => return Err(format!("expected composite type, got {ty}").into()),
            };
            out.extend_from_slice(&(fields.len() as i32).to_be_bytes());
            for field in fields {
                match field.name() {
                    "id" => super::super::pgsid::write_composite_field(&self.id, field.type_(), out)?,
                    "default_id" => super::super::pgsid::write_composite_field(&self.default_id, field.type_(), out)?,
                    "account_id" => super::super::pgsid::write_composite_field(&self.account_id, field.type_(), out)?,
                    "state" => super::super::pgsid::write_composite_field(&self.state, field.type_(), out)?,
                    "states" => super::super::pgsid::write_composite_field(&self.states, field.type_(), out)?,
                    "payload" => super::super::pgsid::write_composite_field(&self.payload, field.type_(), out)?,
                    "audit" => super::super::pgsid::write_composite_field(&self.audit, field.type_(), out)?,
                    "metadata" => super::super::pgsid::write_composite_field(&self.metadata, field.type_(), out)?,
                    "note" => super::super::pgsid::write_composite_field(&self.note, field.type_(), out)?,
                    "created_at" => super::super::pgsid::write_composite_field(&self.created_at, field.type_(), out)?,
                    other => return Err(format!("unexpected composite field {other} in public.events").into()),
                };
            }
            Ok(postgres_types::IsNull::No)
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "events" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 10 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::public::EventId> as postgres_types::ToSql>::accepts(field.type_()),
                        "default_id" => <Option<super::super::public::DefaultEventId> as postgres_types::ToSql>::accepts(field.type_()),
                        "account_id" => <Option<i64> as postgres_types::ToSql>::accepts(field.type_()),
                        "state" => <Option<super::super::public::EventState> as postgres_types::ToSql>::accepts(field.type_()),
                        "states" => <Option<Vec<Option<super::super::public::EventState>>> as postgres_types::ToSql>::accepts(field.type_()),
                        "payload" => <Option<super::super::pgsid::Json> as postgres_types::ToSql>::accepts(field.type_()),
                        "audit" => <Option<super::super::pgsid::Json> as postgres_types::ToSql>::accepts(field.type_()),
                        "metadata" => <Option<super::super::public::EventMetadata> as postgres_types::ToSql>::accepts(field.type_()),
                        "note" => <Option<String> as postgres_types::ToSql>::accepts(field.type_()),
                        "created_at" => <Option<super::super::pgsid::Timestamptz> as postgres_types::ToSql>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }

        postgres_types::to_sql_checked!();
    }

    /// The row type of public.event_details.
    #[derive(Debug, Clone, PartialEq)]
    pub struct EventDetails {
        pub id: Option<super::super::public::EventId>,
        pub actor: Option<super::super::pgsid::Json>,
        pub account_id: Option<i64>,
        pub display_name: Option<String>,
    }

    impl<'a> postgres_types::FromSql<'a> for EventDetails {
        fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<EventDetails, Box<dyn std::error::Error + Sync + Send>> {
            let mut id: Option<super::super::public::EventId> = None;
            let mut actor: Option<super::super::pgsid::Json> = None;
            let mut account_id: Option<i64> = None;
            let mut display_name: Option<String> = None;
            for (field, raw_field) in super::super::pgsid::composite_fields(ty, raw)? {
                match field.name() {
                    "id" => id = <Option<super::super::public::EventId> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "actor" => actor = <Option<super::super::pgsid::Json> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "account_id" => account_id = <Option<i64> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "display_name" => display_name = <Option<String> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    other => return Err(format!("unexpected composite field {other} in public.event_details").into()),
                };
            }
            Ok(Self {
                id,
                actor,
                account_id,
                display_name,
            })
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "event_details" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 4 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::public::EventId> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "actor" => <Option<super::super::pgsid::Json> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "account_id" => <Option<i64> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "display_name" => <Option<String> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }
    }

    impl postgres_types::ToSql for EventDetails {
        fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
            let fields = match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields,
                _ => return Err(format!("expected composite type, got {ty}").into()),
            };
            out.extend_from_slice(&(fields.len() as i32).to_be_bytes());
            for field in fields {
                match field.name() {
                    "id" => super::super::pgsid::write_composite_field(&self.id, field.type_(), out)?,
                    "actor" => super::super::pgsid::write_composite_field(&self.actor, field.type_(), out)?,
                    "account_id" => super::super::pgsid::write_composite_field(&self.account_id, field.type_(), out)?,
                    "display_name" => super::super::pgsid::write_composite_field(&self.display_name, field.type_(), out)?,
                    other => return Err(format!("unexpected composite field {other} in public.event_details").into()),
                };
            }
            Ok(postgres_types::IsNull::No)
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "event_details" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 4 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::public::EventId> as postgres_types::ToSql>::accepts(field.type_()),
                        "actor" => <Option<super::super::pgsid::Json> as postgres_types::ToSql>::accepts(field.type_()),
                        "account_id" => <Option<i64> as postgres_types::ToSql>::accepts(field.type_()),
                        "display_name" => <Option<String> as postgres_types::ToSql>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }

        postgres_types::to_sql_checked!();
    }

    /// The row type of public.event_totals.
    #[derive(Debug, Clone, PartialEq)]
    pub struct EventTotals {
        pub state: Option<super::super::public::EventState>,
        pub total: Option<i64>,
    }

    impl<'a> postgres_types::FromSql<'a> for EventTotals {
        fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<EventTotals, Box<dyn std::error::Error + Sync + Send>> {
            let mut state: Option<super::super::public::EventState> = None;
            let mut total: Option<i64> = None;
            for (field, raw_field) in super::super::pgsid::composite_fields(ty, raw)? {
                match field.name() {
                    "state" => state = <Option<super::super::public::EventState> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "total" => total = <Option<i64> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    other => return Err(format!("unexpected composite field {other} in public.event_totals").into()),
                };
            }
            Ok(Self {
                state,
                total,
            })
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "event_totals" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 2 && fields.iter().all(|field| match field.name() {
                        "state" => <Option<super::super::public::EventState> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "total" => <Option<i64> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }
    }

    impl postgres_types::ToSql for EventTotals {
        fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
            let fields = match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields,
                _ => return Err(format!("expected composite type, got {ty}").into()),
            };
            out.extend_from_slice(&(fields.len() as i32).to_be_bytes());
            for field in fields {
                match field.name() {
                    "state" => super::super::pgsid::write_composite_field(&self.state, field.type_(), out)?,
                    "total" => super::super::pgsid::write_composite_field(&self.total, field.type_(), out)?,
                    other => return Err(format!("unexpected composite field {other} in public.event_totals").into()),
                };
            }
            Ok(postgres_types::IsNull::No)
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "event_totals" && ty.schema() == "public" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 2 && fields.iter().all(|field| match field.name() {
                        "state" => <Option<super::super::public::EventState> as postgres_types::ToSql>::accepts(field.type_()),
                        "total" => <Option<i64> as postgres_types::ToSql>::accepts(field.type_()),
                        _ => false,
                    }),
                    _ => false,
                }
            } else {
                false
            }
        }

        postgres_types::to_sql_checked!();
    }
}
