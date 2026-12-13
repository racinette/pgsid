/// The enum billing.event_state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, postgres_types::ToSql, postgres_types::FromSql)]
#[postgres(name = "event_state")]
pub enum EventState {
    #[postgres(name = "pending")]
    Pending,
    #[postgres(name = "paid")]
    Paid,
}

/// The composite type billing.event_metadata.
#[derive(Debug, Clone, PartialEq)]
pub struct EventMetadata {
    pub event: Option<super::public::EventId>,
}

impl<'a> postgres_types::FromSql<'a> for EventMetadata {
    fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<EventMetadata, Box<dyn std::error::Error + Sync + Send>> {
        let mut event: Option<super::public::EventId> = None;
        for (field, raw_field) in super::pgsid::composite_fields(ty, raw)? {
            match field.name() {
                "event" => event = <Option<super::public::EventId> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                other => return Err(format!("unexpected composite field {other} in billing.event_metadata").into()),
            };
        }
        Ok(Self {
            event,
        })
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        if ty.name() == "event_metadata" && ty.schema() == "billing" {
            match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields.len() == 1 && fields.iter().all(|field| match field.name() {
                    "event" => <Option<super::public::EventId> as postgres_types::FromSql<'a>>::accepts(field.type_()),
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
                "event" => super::pgsid::write_composite_field(&self.event, field.type_(), out)?,
                other => return Err(format!("unexpected composite field {other} in billing.event_metadata").into()),
            };
        }
        Ok(postgres_types::IsNull::No)
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        if ty.name() == "event_metadata" && ty.schema() == "billing" {
            match ty.kind() {
                postgres_types::Kind::Composite(fields) => fields.len() == 1 && fields.iter().all(|field| match field.name() {
                    "event" => <Option<super::public::EventId> as postgres_types::ToSql>::accepts(field.type_()),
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

/// The domain billing.event_id.
#[derive(Debug, Clone, PartialEq)]
pub struct EventId(pub i64);

impl<'a> postgres_types::FromSql<'a> for EventId {
    fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<EventId, Box<dyn std::error::Error + Sync + Send>> {
        Ok(EventId(<i64 as postgres_types::FromSql<'a>>::from_sql(super::pgsid::domain_base(ty), raw)?))
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "event_id" && ty.schema() == "billing") || <i64 as postgres_types::FromSql<'a>>::accepts(super::pgsid::domain_base(ty))
    }
}

impl postgres_types::ToSql for EventId {
    fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
        <i64 as postgres_types::ToSql>::to_sql(&self.0, super::pgsid::domain_base(ty), out)
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "event_id" && ty.schema() == "billing") || <i64 as postgres_types::ToSql>::accepts(super::pgsid::domain_base(ty))
    }

    postgres_types::to_sql_checked!();
}

/// A row of billing.events.
#[derive(Debug, Clone, PartialEq)]
pub struct Events {
    pub id: EventId,
    pub source_id: super::public::EventId,
    pub state: EventState,
    pub metadata: Option<EventMetadata>,
}

impl Events {
    /// Reads a row holding these columns, by name.
    pub fn from_row(row: &tokio_postgres::Row) -> Result<Self, tokio_postgres::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            source_id: row.try_get("source_id")?,
            state: row.try_get("state")?,
            metadata: row.try_get("metadata")?,
        })
    }
}

/// The columns of billing.events, each omitted until given.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct EventsCheckInput {
    pub id: super::pgsid::CheckValue<EventId>,
    pub source_id: super::pgsid::CheckValue<super::public::EventId>,
    pub state: super::pgsid::CheckValue<EventState>,
    pub metadata: super::pgsid::CheckValue<EventMetadata>,
}

impl EventsCheckInput {
    /// Evaluates the CHECKs of billing.events, and those of its columns' domains, on the columns given, in the order the server meets them.
    pub fn evaluate(&self) -> Vec<super::pgsid::CheckEvaluation> {
        super::pgsid::evaluator::checks::checks_alone(super::pgsid::evaluator::checks::row_evaluations(&["id", "source_id", "state", "metadata"], self.domain_checks(None), self.row(None, &[])))
    }

    fn domain_checks(&self, _filled: Option<&[&str]>) -> Vec<(&'static str, &'static str, Vec<super::pgsid::CheckEvaluation>)> {
        vec!(("source_id", "event_id", super::public::EventId::check_constraints(self.source_id.as_ref())))
    }

    fn row(&self, filled: Option<&[&str]>, _kept: &[&str]) -> super::pgsid::evaluator::checks::Routed {
        super::pgsid::evaluator::checks::unread_merge(vec!(super::pgsid::evaluator::checks::unread_read(&self.metadata, "billing.events", "metadata", || {
            let value = super::pgsid::evaluator::checks::read(&self.metadata, Ok(super::pgsid::evaluator::checkruntime::CompositeValue::Unknown), Ok(super::pgsid::evaluator::checkruntime::CompositeValue::Null), |value| super::pgsid::evaluator::checks::part_0(&value));
            super::pgsid::evaluator::checks::container_fault(&value, |value| match value {
                super::pgsid::evaluator::checkruntime::CompositeValue::Error(error) => Some(super::pgsid::evaluator::checks::Fault::Error(error.clone())),
                super::pgsid::evaluator::checkruntime::CompositeValue::Unknown => Some(super::pgsid::evaluator::checks::Fault::Database),
                super::pgsid::evaluator::checkruntime::CompositeValue::Unimplemented => Some(super::pgsid::evaluator::checks::Fault::Unsupported),
                _ => None,
            })
        })).into_iter().flatten().collect(), super::pgsid::evaluator::checks::Routed::Checks(Some("events"), super::pgsid::evaluator::checks::reported(vec!(super::pgsid::evaluator::checks::not_null("billing.events", "events_id_not_null", "id", "null value in column \"id\" of relation \"events\" violates not-null constraint", &self.id, super::pgsid::evaluator::checks::filled(filled, "id", false)), super::pgsid::evaluator::checks::not_null("billing.events", "events_source_id_not_null", "source_id", "null value in column \"source_id\" of relation \"events\" violates not-null constraint", &self.source_id, super::pgsid::evaluator::checks::filled(filled, "source_id", false)), super::pgsid::evaluator::checks::not_null("billing.events", "events_state_not_null", "state", "null value in column \"state\" of relation \"events\" violates not-null constraint", &self.state, super::pgsid::evaluator::checks::filled(filled, "state", false))))))
    }

    /// The first constraint of the table the columns fail, as the server would report it.
    pub fn validate(&self) -> Result<(), super::pgsid::CheckError> {
        super::pgsid::evaluator::checks::validate_row(&["id", "source_id", "state", "metadata"], self.domain_checks(None), self.row(None, &[]))
    }

    /// As `validate`, for a row a statement writes, which leaves `filled` to the database that never fills them with NULL and keeps `kept` unchanged, and whether the row is decided.
    #[allow(dead_code)]
    pub(crate) fn validate_written(&self, filled: &[&str], kept: &[&str]) -> Result<bool, super::pgsid::CheckError> {
        super::pgsid::evaluator::checks::validate_written(&["id", "source_id", "state", "metadata"], self.domain_checks(Some(filled)), kept, self.row(Some(filled), kept))
    }
}

impl From<&Events> for EventsCheckInput {
    fn from(row: &Events) -> Self {
        Self {
            id: super::pgsid::CheckValue::Value(row.id.clone()),
            source_id: super::pgsid::CheckValue::Value(row.source_id.clone()),
            state: super::pgsid::CheckValue::Value(row.state.clone()),
            metadata: super::pgsid::CheckValue::from(row.metadata.clone()),
        }
    }
}

pub mod row_types {
    /// The row type of billing.events.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Events {
        pub id: Option<super::super::billing::EventId>,
        pub source_id: Option<super::super::public::EventId>,
        pub state: Option<super::super::billing::EventState>,
        pub metadata: Option<super::super::billing::EventMetadata>,
    }

    impl<'a> postgres_types::FromSql<'a> for Events {
        fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<Events, Box<dyn std::error::Error + Sync + Send>> {
            let mut id: Option<super::super::billing::EventId> = None;
            let mut source_id: Option<super::super::public::EventId> = None;
            let mut state: Option<super::super::billing::EventState> = None;
            let mut metadata: Option<super::super::billing::EventMetadata> = None;
            for (field, raw_field) in super::super::pgsid::composite_fields(ty, raw)? {
                match field.name() {
                    "id" => id = <Option<super::super::billing::EventId> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "source_id" => source_id = <Option<super::super::public::EventId> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "state" => state = <Option<super::super::billing::EventState> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    "metadata" => metadata = <Option<super::super::billing::EventMetadata> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    other => return Err(format!("unexpected composite field {other} in billing.events").into()),
                };
            }
            Ok(Self {
                id,
                source_id,
                state,
                metadata,
            })
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "events" && ty.schema() == "billing" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 4 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::billing::EventId> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "source_id" => <Option<super::super::public::EventId> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "state" => <Option<super::super::billing::EventState> as postgres_types::FromSql<'a>>::accepts(field.type_()),
                        "metadata" => <Option<super::super::billing::EventMetadata> as postgres_types::FromSql<'a>>::accepts(field.type_()),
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
                    "source_id" => super::super::pgsid::write_composite_field(&self.source_id, field.type_(), out)?,
                    "state" => super::super::pgsid::write_composite_field(&self.state, field.type_(), out)?,
                    "metadata" => super::super::pgsid::write_composite_field(&self.metadata, field.type_(), out)?,
                    other => return Err(format!("unexpected composite field {other} in billing.events").into()),
                };
            }
            Ok(postgres_types::IsNull::No)
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "events" && ty.schema() == "billing" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 4 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::billing::EventId> as postgres_types::ToSql>::accepts(field.type_()),
                        "source_id" => <Option<super::super::public::EventId> as postgres_types::ToSql>::accepts(field.type_()),
                        "state" => <Option<super::super::billing::EventState> as postgres_types::ToSql>::accepts(field.type_()),
                        "metadata" => <Option<super::super::billing::EventMetadata> as postgres_types::ToSql>::accepts(field.type_()),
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
