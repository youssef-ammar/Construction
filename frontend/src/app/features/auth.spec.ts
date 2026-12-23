import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { AuthPage } from './auth';

function render(mode: string) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]), provideHttpClient(), provideTranslateService(),
      { provide: ActivatedRoute, useValue: { snapshot: { data: { mode }, fragment: null, queryParamMap: new Map() } } },
    ],
  });
  const fixture = TestBed.createComponent(AuthPage);
  fixture.detectChanges();
  return fixture;
}

describe('AuthPage', () => {
  it('requires a valid email and a password before sign-in', () => {
    const fixture = render('login');
    const button = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button[type=submit]')!;
    expect(button().disabled).toBe(true);
    fixture.componentInstance.form.setValue({ email: 'a@b.co', password: 'x' });
    fixture.detectChanges();
    expect(button().disabled).toBe(false);
  });

  it('enforces the password rules on the set-password screen', () => {
    const { form } = render('reset').componentInstance;
    for (const weak of ['short1', 'lettersonlyxx', '123456789012']) {
      form.controls.password.setValue(weak);
      expect(form.valid).toBe(false);
    }
    form.controls.password.setValue('Correct-horse-1');
    expect(form.valid).toBe(true);
  });
});
