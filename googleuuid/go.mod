module github.com/racinette/pgsid/googleuuid

go 1.25.0

require (
	github.com/google/uuid v1.6.0
	github.com/racinette/pgsid/go v0.1.0
)

require github.com/jackc/pgx/v5 v5.10.0 // indirect

replace github.com/racinette/pgsid/go => ../go
