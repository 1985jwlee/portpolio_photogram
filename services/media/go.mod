module github.com/photogram/media-service

go 1.23.0

// 생성된 protobuf 코드는 별도 모듈이며 로컬 경로로 연결한다. 계약이 바뀌면 재생성 후
// 곧바로 컴파일 오류로 드러난다 — 서비스마다 코드를 복사하면 그 신호가 사라진다.
replace github.com/photogram/contracts/gen/go => ../../contracts/gen/go

require (
	entgo.io/ent v0.14.1
	github.com/confluentinc/confluent-kafka-go/v2 v2.6.1
	github.com/google/uuid v1.6.0
	github.com/lib/pq v1.10.9
	github.com/minio/minio-go/v7 v7.0.80
	github.com/photogram/contracts/gen/go v0.0.0-00010101000000-000000000000
	golang.org/x/image v0.23.0
	google.golang.org/protobuf v1.36.6
)

require (
	ariga.io/atlas v0.19.1-0.20240203083654-5948b60a8e43 // indirect
	github.com/agext/levenshtein v1.2.1 // indirect
	github.com/apparentlymart/go-textseg/v13 v13.0.0 // indirect
	github.com/dustin/go-humanize v1.0.1 // indirect
	github.com/go-ini/ini v1.67.0 // indirect
	github.com/go-openapi/inflect v0.19.0 // indirect
	github.com/goccy/go-json v0.10.3 // indirect
	github.com/google/go-cmp v0.6.0 // indirect
	github.com/hashicorp/hcl/v2 v2.13.0 // indirect
	github.com/klauspost/compress v1.17.11 // indirect
	github.com/klauspost/cpuid/v2 v2.2.8 // indirect
	github.com/minio/md5-simd v1.1.2 // indirect
	github.com/mitchellh/go-wordwrap v0.0.0-20150314170334-ad45545899c7 // indirect
	github.com/rs/xid v1.6.0 // indirect
	github.com/zclconf/go-cty v1.8.0 // indirect
	golang.org/x/crypto v0.28.0 // indirect
	golang.org/x/mod v0.20.0 // indirect
	golang.org/x/net v0.30.0 // indirect
	golang.org/x/sys v0.26.0 // indirect
	golang.org/x/text v0.21.0 // indirect
)
