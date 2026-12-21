# 짤통

짤통은 ComfyUI 결과 이미지를 빠르게 보고, 분류하고, 비교하기 위한 Electron 기반 이미지 관리 도구입니다.

## 다운로드 및 실행

일반 사용자는 Node.js나 npm 설치가 필요하지 않습니다.

1. GitHub Releases에서 최신 버전의 Windows 포터블 exe를 다운로드합니다.
2. 예: `짤통-0.1.0-win.exe`
3. 다운로드한 exe를 실행합니다.

별도의 설치 과정, Node.js, `npm install`은 필요하지 않습니다.

실사용할 때는 `start-app.bat`가 아니라 포터블 exe를 직접 실행하거나, 그 exe의 바로가기를 바탕화면/시작 화면에 고정하세요. `start-app.bat`와 `npm start`는 개발용이라 CMD 창이 뜰 수 있습니다.

Windows 보안 경고가 뜨면 `추가 정보` → `실행`을 눌러 실행할 수 있습니다. 개인 앱이라 코드 서명이 되어 있지 않아 보안 경고가 뜰 수 있습니다.

## 주요 기능

- 이미지 폴더 열기
- 썸네일 목록 보기
- 베스트 / 1군 / 2군 / 버림 분류
- 작업물 / GPT / 참고 분류
- 태그 추가와 필터
- 모델명 필터
- 해상도 필터
- 전체화면 보기
- 비교보기
- 프롬프트 / 메타데이터 확인
- Discord 전송
- 폰 공유

## 기본 단축키

| 단축키 | 기능 |
| --- | --- |
| `B` 또는 `4` | 베스트 |
| `F` 또는 `1` | 1군 |
| `S` 또는 `2` | 2군 |
| `D` 또는 `3` | 버림 |
| `Z` | 되돌리기 |
| `C` | 비교보기 |
| `Y` | 비교화면 동기화 |
| `R` | 비교화면 확대/이동 초기화 |
| `Esc` | 닫기 |

단축키는 설정 화면에서 변경할 수 있습니다.

## 데이터 저장 위치

앱 설정, 분류 데이터, 태그 등은 로컬 PC에 저장됩니다.

Windows 기준 저장 위치:

```text
%APPDATA%\jjaltong
```

앱을 삭제해도 이 폴더가 남아 있으면 기존 분류 데이터가 유지될 수 있습니다. 백업이 필요하면 이 폴더를 따로 백업하면 됩니다.

## 개발자용 실행 방법

아래 내용은 소스코드를 직접 받아 수정하거나 개발할 때만 필요합니다.

Node.js LTS가 필요합니다.

```bash
npm install
npm start
```

또는 Windows에서 `start-app.bat` 파일을 실행해도 됩니다.

개발용 실행은 CMD 창이 뜨는 것이 정상입니다. 일반 사용자는 GitHub Releases 또는 `dist` 폴더의 exe를 직접 실행하세요.

## 포터블 exe 빌드 방법

개발자가 새 exe를 만들 때 사용합니다.

```bash
npm install
npm run dist
```

결과물은 `dist` 폴더에 생성됩니다.

Windows 포터블 실행 파일 예:

```text
dist\짤통-0.1.0-win.exe
```

이 exe를 직접 실행하면 별도의 CMD 창 없이 앱 창만 열립니다. 바탕화면 바로가기나 시작 화면 고정도 이 exe를 대상으로 만드세요.

`dist` 폴더는 GitHub 코드 저장소에 올리지 않고, GitHub Releases에 따로 업로드합니다.

## 주의사항

- 개인 이미지, 캐시, Discord webhook 주소는 GitHub에 올리지 않습니다.
- Discord webhook은 앱 설정에서 직접 입력해야 합니다.
- `dist`, `node_modules`, `cache` 폴더는 Git에 포함하지 않습니다.

## 개발 메모

이 프로젝트는 Electron 기반입니다.

주요 파일:

- `main.js`: Electron 메인 프로세스, 파일 접근, 썸네일, 공유/전송 기능
- `preload.js`: 화면과 Electron 기능을 연결하는 bridge
- `index.html`: 실제 UI와 대부분의 화면 로직
- `package.json`: 프로젝트 정보와 실행 스크립트
