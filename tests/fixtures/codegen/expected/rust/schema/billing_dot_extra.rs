/// The domain billing.extra.event_id.
#[derive(Debug, Clone, PartialEq)]
pub struct EventId(pub i64);

impl<'a> postgres_types::FromSql<'a> for EventId {
    fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<EventId, Box<dyn std::error::Error + Sync + Send>> {
        Ok(EventId(<i64 as postgres_types::FromSql<'a>>::from_sql(super::pgsid::domain_base(ty), raw)?))
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "event_id" && ty.schema() == "billing.extra") || <i64 as postgres_types::FromSql<'a>>::accepts(super::pgsid::domain_base(ty))
    }
}

impl postgres_types::ToSql for EventId {
    fn to_sql(&self, ty: &postgres_types::Type, out: &mut bytes::BytesMut) -> Result<postgres_types::IsNull, Box<dyn std::error::Error + Sync + Send>> {
        <i64 as postgres_types::ToSql>::to_sql(&self.0, super::pgsid::domain_base(ty), out)
    }

    fn accepts(ty: &postgres_types::Type) -> bool {
        (ty.name() == "event_id" && ty.schema() == "billing.extra") || <i64 as postgres_types::ToSql>::accepts(super::pgsid::domain_base(ty))
    }

    postgres_types::to_sql_checked!();
}

/// A row of billing.extra.events.
#[derive(Debug, Clone, PartialEq)]
pub struct Events {
    pub id: EventId,
}

impl Events {
    /// Reads a row holding these columns, by name.
    pub fn from_row(row: &tokio_postgres::Row) -> Result<Self, tokio_postgres::Error> {
        Ok(Self {
            id: row.try_get("id")?,
        })
    }
}

pub mod row_types {
    /// The row type of billing.extra.events.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Events {
        pub id: Option<super::super::billing_dot_extra::EventId>,
    }

    impl<'a> postgres_types::FromSql<'a> for Events {
        fn from_sql(ty: &postgres_types::Type, raw: &'a [u8]) -> Result<Events, Box<dyn std::error::Error + Sync + Send>> {
            let mut id: Option<super::super::billing_dot_extra::EventId> = None;
            for (field, raw_field) in super::super::pgsid::composite_fields(ty, raw)? {
                match field.name() {
                    "id" => id = <Option<super::super::billing_dot_extra::EventId> as postgres_types::FromSql<'a>>::from_sql_nullable(field.type_(), raw_field)?,
                    other => return Err(format!("unexpected composite field {other} in billing.extra.events").into()),
                };
            }
            Ok(Self {
                id,
            })
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "events" && ty.schema() == "billing.extra" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 1 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::billing_dot_extra::EventId> as postgres_types::FromSql<'a>>::accepts(field.type_()),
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
                    other => return Err(format!("unexpected composite field {other} in billing.extra.events").into()),
                };
            }
            Ok(postgres_types::IsNull::No)
        }

        fn accepts(ty: &postgres_types::Type) -> bool {
            if ty.name() == "events" && ty.schema() == "billing.extra" {
                match ty.kind() {
                    postgres_types::Kind::Composite(fields) => fields.len() == 1 && fields.iter().all(|field| match field.name() {
                        "id" => <Option<super::super::billing_dot_extra::EventId> as postgres_types::ToSql>::accepts(field.type_()),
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
