// F13 查史低的小視窗：右鍵選單、作品頁徽章的「看完整資料」開啟（§7.1）。
import { LookupPanel } from '../../components/LookupPanel';
import { RateNote } from '../../components/Money';
import { workIdFromSearch } from '../../lib/ids';

export function App() {
  const id = workIdFromSearch(window.location.search);
  return (
    <main className="p-3 text-sm text-gray-900">
      <h1 className="mb-2 text-base font-bold">DL_Assistant 查史低</h1>
      {id ? (
        <>
          <LookupPanel id={id} auto />
          <RateNote />
        </>
      ) : (
        <p role="alert" className="text-red-600">
          作品編號不正確，請從 DLsite 的作品連結按右鍵重新查詢。
        </p>
      )}
    </main>
  );
}
