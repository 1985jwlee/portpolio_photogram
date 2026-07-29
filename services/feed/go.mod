module github.com/photogram/feed-service

go 1.23.0

replace github.com/photogram/contracts/gen/go => ../../contracts/gen/go

require (
	entgo.io/ent v0.14.1
	github.com/confluentinc/confluent-kafka-go/v2 v2.6.1
	github.com/google/uuid v1.6.0
	github.com/lib/pq v1.10.9
	github.com/photogram/contracts/gen/go v0.0.0-00010101000000-000000000000
	github.com/redis/go-redis/v9 v9.7.0
	google.golang.org/protobuf v1.36.6
)

require (
	ariga.io/atlas v0.19.1-0.20240203083654-5948b60a8e43 // indirect
	github.com/agext/levenshtein v1.2.1 // indirect
	github.com/apparentlymart/go-textseg/v13 v13.0.0 // indirect
	github.com/cespare/xxhash/v2 v2.2.0 // indirect
	github.com/dgryski/go-rendezvous v0.0.0-20200823014737-9f7001d12a5f // indirect
	github.com/go-openapi/inflect v0.19.0 // indirect
	github.com/google/go-cmp v0.6.0 // indirect
	github.com/hashicorp/hcl/v2 v2.13.0 // indirect
	github.com/mitchellh/go-wordwrap v0.0.0-20150314170334-ad45545899c7 // indirect
	github.com/zclconf/go-cty v1.8.0 // indirect
	golang.org/x/mod v0.20.0 // indirect
	golang.org/x/text v0.18.0 // indirect
)
