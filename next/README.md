# 짤통 Next

기존 짤통을 완전히 종료하고 프로젝트 폴더에서 `npm run next`를 실행합니다.
처음 소스 코드를 받았다면 먼저 `npm install`을 실행합니다.
기존 화면으로 돌아가려면 Next를 종료하고 `npm start` 또는 기존 포터블 exe를 실행합니다.
현재 포터블 빌드에는 Next가 포함되지 않습니다.

## 미리보기에서 달라지는 점

- 왼쪽에서 분류와 폴더를 전환합니다. 상단에서 검색하고 필터를 조합합니다.
- 오른쪽에서 기본 정보, 프롬프트, 원본 메타데이터를 탭으로 전환합니다.
- Next의 분류, 태그, 설정, 마지막 폴더는 별도 저장 공간을 사용합니다.
  기존 화면과 자동 동기화되지 않으므로 실제 선별을 이어가려면 기존 화면을 사용하세요.
- 두 화면은 같은 `%APPDATA%\jjaltong` 아래의 썸네일 및 스캔 캐시를 공유합니다.
  Next에서는 원본 파일을 휴지통으로 보내는 동작을 막았습니다.

## 구현

`workspace.tsx`는 React로 도구 모음, 사이드바와 정보 탭을 그립니다.
기존 갤러리와 입력 컨트롤을 재사용하며 `npm run build:next`로 타입 검사 후
`out/workspace.js`를 생성합니다.

## 빈 화면 이미지

[prints.png](./prints.png)는 내장 이미지 생성 도구로 만든 투명 배경 일러스트입니다. 사용한 프롬프트는 다음과 같습니다.

> Transparent PNG illustration for the empty state of a premium photo library app. Three slightly overlapping, fanned square prints with narrow ivory paper borders. Center upright in front: vivid teal alpine lake, snowy jagged peaks and tiny red cabin. Left tilted: peach sunset over lavender mountains. Right tilted: deep green forest and yellow morning sky. Painterly graphic travel posters with fine grain, clean stylish silhouettes, restrained paper shadows. Centered compact group filling a landscape 3:2 image. No text, no UI, no objects outside the three prints.
