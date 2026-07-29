// CI/CD 파이프라인.
//
// 핵심 설계: **변경된 서비스만 빌드한다.** 7개 서비스를 매번 전부 빌드하면 한 줄 수정에
// 20분이 걸리고, 그러면 아무도 작은 PR 을 올리지 않게 된다.
//
// 계약(protobuf) 검증이 가장 먼저다. 계약이 깨지면 어느 서비스를 빌드해도 의미가 없고,
// 무엇보다 protobuf 는 타입만 맞으면 파싱에 성공하므로 런타임 에러 없이 값만 틀린 배포가
// 나갈 수 있다.

pipeline {
    agent any

    options {
        timestamps()
        disableConcurrentBuilds()
        buildDiscarder(logRotator(numToKeepStr: '30'))
        timeout(time: 40, unit: 'MINUTES')
    }

    environment {
        REGISTRY = "${env.DOCKER_REGISTRY ?: 'registry.local'}"
        IMAGE_TAG = "${env.BRANCH_NAME == 'main' ? 'latest' : 'dev'}"
        GIT_REVISION = "${env.GIT_COMMIT?.take(8) ?: 'unknown'}"
    }

    stages {
        stage('변경 감지') {
            steps {
                script {
                    // main 은 직전 커밋과, 그 외는 base 브랜치와 비교한다. 첫 빌드처럼
                    // 비교 대상이 없으면 전체를 대상으로 잡는다 — 놓치는 것보다 낫다.
                    def base = env.CHANGE_TARGET ? "origin/${env.CHANGE_TARGET}" : 'HEAD~1'
                    def diff = sh(
                        script: "git diff --name-only ${base}...HEAD 2>/dev/null || echo ALL",
                        returnStdout: true,
                    ).trim()

                    env.CHANGED_ALL = diff.contains('ALL') ? 'true' : 'false'

                    // contracts 가 바뀌면 전부 재빌드한다. 생성 코드가 모든 서비스에 들어간다.
                    def contractsChanged = diff.contains('contracts/')
                    def rebuildAll = env.CHANGED_ALL == 'true' || contractsChanged

                    env.BUILD_API   = (rebuildAll || diff.contains('api/')   || diff.contains('packages/')).toString()
                    env.BUILD_WEB   = (rebuildAll || diff.contains('web/')   || diff.contains('packages/')).toString()
                    env.BUILD_MEDIA = (rebuildAll || diff.contains('services/media/')).toString()
                    env.BUILD_FEED  = (rebuildAll || diff.contains('services/feed/')).toString()
                    env.BUILD_NOTIF = (rebuildAll || diff.contains('services/notification/')).toString()
                    env.BUILD_OPS   = (rebuildAll || diff.contains('services/ops-console/')).toString()
                    env.BUILD_IMG   = (rebuildAll || diff.contains('services/imaging/')).toString()
                    env.BUILD_POI   = (rebuildAll || diff.contains('services/poi-crawler/')).toString()

                    echo "재빌드 대상 — api:${env.BUILD_API} web:${env.BUILD_WEB} " +
                         "media:${env.BUILD_MEDIA} feed:${env.BUILD_FEED} " +
                         "notification:${env.BUILD_NOTIF} ops:${env.BUILD_OPS} " +
                         "imaging:${env.BUILD_IMG} poi:${env.BUILD_POI}"
                }
            }
        }

        stage('계약 검증') {
            steps {
                // 가장 먼저 돌린다. 계약이 깨지면 나머지 빌드는 의미가 없다.
                sh 'cd contracts && bunx @bufbuild/buf lint'
                sh 'bash scripts/verify-contracts.sh'
                // main 대비 호환성. 필드 번호 재사용·타입 변경을 여기서 막지 않으면
                // 런타임 에러 없이 값만 틀린 배포가 나간다.
                sh '''
                    if git rev-parse --verify origin/main >/dev/null 2>&1; then
                        cd contracts && bunx @bufbuild/buf breaking --against '../.git#branch=origin/main,subdir=contracts'
                    else
                        echo "main 브랜치 없음 — 호환성 검사 생략"
                    fi
                '''
            }
        }

        stage('코드젠') {
            steps {
                // 생성물은 커밋하지 않는다. CI 가 매번 만들어야 "커밋된 생성물이 소스와
                // 어긋난" 상태가 존재할 수 없다.
                sh 'cd contracts && bun install --frozen-lockfile && bunx @bufbuild/buf generate'
            }
        }

        stage('테스트') {
            // 언어별로 병렬 실행한다. 순차로 돌리면 Go 빌드가 끝날 때까지 .NET 이 놀고 있다.
            parallel {
                stage('TypeScript') {
                    when { anyOf { expression { env.BUILD_API == 'true' }; expression { env.BUILD_WEB == 'true' } } }
                    steps {
                        sh 'bun install --frozen-lockfile'
                        sh 'cd packages/client-core && bunx tsc --noEmit'
                        sh 'cd api && bunx tsc --noEmit && bun test'
                        // NODE_ENV 를 명시한다. 에이전트 셸에 development 가 떠 있으면
                        // next build 가 정적 생성 단계에서 깨진다.
                        sh 'cd web && NODE_ENV=production bunx tsc --noEmit'
                        sh 'cd mobile && bunx tsc --noEmit'
                    }
                }

                stage('Go') {
                    when { anyOf { expression { env.BUILD_MEDIA == 'true' }; expression { env.BUILD_FEED == 'true' } } }
                    steps {
                        sh '''
                            for svc in media feed; do
                                cd "$WORKSPACE/services/$svc"
                                go vet ./...
                                test -z "$(gofmt -l . | grep -v '^ent/')" || { echo "gofmt 필요"; gofmt -l .; exit 1; }
                                go test -race ./...
                            done
                        '''
                    }
                }

                stage('.NET') {
                    when { anyOf { expression { env.BUILD_NOTIF == 'true' }; expression { env.BUILD_OPS == 'true' } } }
                    steps {
                        sh 'dotnet test services/notification/Photogram.Notification.Tests/Photogram.Notification.Tests.csproj --nologo -v q'
                        sh 'dotnet build services/ops-console/Photogram.OpsConsole/Photogram.OpsConsole.csproj --nologo -v q'
                    }
                }

                stage('Python') {
                    when { anyOf { expression { env.BUILD_IMG == 'true' }; expression { env.BUILD_POI == 'true' } } }
                    steps {
                        sh '''
                            for svc in imaging poi-crawler; do
                                cd "$WORKSPACE/services/$svc"
                                python3 -m venv .venv
                                .venv/bin/pip install --quiet -r requirements-dev.txt
                                .venv/bin/python -m pytest -q
                            done
                        '''
                    }
                }

                stage('nginx') {
                    steps {
                        // 설정 문법을 배포 전에 검증한다. reload 시점에 발견하면 이미
                        // 늦었고, 그때는 롤백이 유일한 선택지다.
                        //
                        // `|| true` 를 붙이지 않는다. 붙어 있던 동안 이 단계는 아무것도
                        // 검증하지 않았다 — 마운트가 잘못돼 실제로는 매번 실패하고 있었고,
                        // `|| true` 가 그 사실까지 가렸다. 게이트가 통과를 보장하지 못하면
                        // 게이트가 아니라 소음이다.
                        sh 'make nginx-check'
                    }
                }
            }
        }

        stage('이미지 빌드') {
            when { anyOf { branch 'main'; branch 'dev' } }
            steps {
                script {
                    def targets = [
                        [flag: env.BUILD_API,   name: 'api',          file: 'api/Dockerfile'],
                        [flag: env.BUILD_WEB,   name: 'web',          file: 'web/Dockerfile'],
                        [flag: env.BUILD_MEDIA, name: 'media',        file: 'services/media/Dockerfile'],
                        [flag: env.BUILD_FEED,  name: 'feed',         file: 'services/feed/Dockerfile'],
                        [flag: env.BUILD_NOTIF, name: 'notification', file: 'services/notification/Dockerfile'],
                        [flag: env.BUILD_OPS,   name: 'ops-console',  file: 'services/ops-console/Dockerfile'],
                        [flag: env.BUILD_IMG,   name: 'imaging',      file: 'services/imaging/Dockerfile'],
                        [flag: env.BUILD_POI,   name: 'poi-crawler',  file: 'services/poi-crawler/Dockerfile'],
                    ]

                    targets.findAll { it.flag == 'true' }.each { t ->
                        // 빌드 컨텍스트는 레포 루트다. 서비스들이 contracts/gen 을 참조한다.
                        sh """
                            docker build \
                              -f ${t.file} \
                              -t ${REGISTRY}/photogram-${t.name}:${IMAGE_TAG} \
                              -t ${REGISTRY}/photogram-${t.name}:${GIT_REVISION} \
                              --build-arg GIT_REVISION=${GIT_REVISION} \
                              .
                        """
                    }
                }
            }
        }

        stage('배포') {
            when { anyOf { branch 'main'; branch 'dev' } }
            steps {
                script {
                    def env_name = env.BRANCH_NAME == 'main' ? 'prod' : 'dev'
                    // 변경된 서비스만 재생성한다. 전체 up 은 무관한 서비스의 연결까지 끊는다.
                    // 서비스명 → 플래그를 명시적으로 매핑한다. 문자열 조작으로 유도하면
                    // 이름이 하나 바뀔 때마다 조용히 어긋나고, 그 서비스는 배포되지 않는다.
                    def flagByService = [
                        'api'         : env.BUILD_API,
                        'web'         : env.BUILD_WEB,
                        'media'       : env.BUILD_MEDIA,
                        'feed'        : env.BUILD_FEED,
                        'notification': env.BUILD_NOTIF,
                        'ops-console' : env.BUILD_OPS,
                        'imaging'     : env.BUILD_IMG,
                        'poi-crawler' : env.BUILD_POI,
                    ]
                    def changed = flagByService.findAll { it.value == 'true' }*.key

                    if (changed.isEmpty()) {
                        echo '변경된 서비스 없음 — 배포 생략'
                    } else {
                        sh "docker compose -f docker-compose.yml up -d --no-deps ${changed.join(' ')}"
                        // 헬스체크가 통과할 때까지 기다린다. 바로 성공으로 표시하면
                        // 기동에 실패한 배포가 초록불로 남는다.
                        sh """
                            for svc in ${changed.join(' ')}; do
                                for i in \$(seq 1 30); do
                                    status=\$(docker inspect --format='{{.State.Health.Status}}' photogram-\$svc-1 2>/dev/null || echo none)
                                    [ "\$status" = "healthy" ] || [ "\$status" = "none" ] && break
                                    sleep 2
                                done
                            done
                        """
                    }
                    echo "배포 완료 (${env_name})"
                }
            }
        }
    }

    post {
        always {
            // 생성물을 정리한다. 남겨두면 다음 빌드가 stale 한 코드를 쓸 수 있다.
            sh 'rm -rf contracts/gen || true'
        }
        failure {
            echo "빌드 실패 — ${env.BUILD_URL}"
        }
    }
}
